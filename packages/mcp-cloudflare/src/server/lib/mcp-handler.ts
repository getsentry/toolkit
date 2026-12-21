/**
 * MCP Handler using createMcpHandler from the MCP TypeScript SDK.
 *
 * Stateless request handling approach:
 * - Uses createMcpHandler to wrap the MCP server
 * - OAuth requests extract auth props from ExecutionContext (set by OAuth provider)
 * - Sentry-Bearer requests pass an explicit upstream token directly
 * - Context captured in tool handler closures during buildServer()
 * - No session state required - each request is independent
 *
 * Direct Sentry-Bearer mode intentionally does not validate, store, refresh,
 * or revoke the upstream token. It only supplies that token to ServerContext.
 */

import type { ExportedHandler } from "@cloudflare/workers-types";
import * as Sentry from "@sentry/cloudflare";
import { buildServer } from "@sentry/mcp-core/server";
import {
  ACTIVE_ACCESS,
  type Access,
  parseAccess,
} from "@sentry/mcp-core/access";
import { logWarn } from "@sentry/mcp-core/telem/logging";
import type { ServerContext } from "@sentry/mcp-core/types";
import {
  createMcpHandler,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import {
  MAX_MCP_REQUEST_BODY_BYTES,
  boundMcpRequestBody,
} from "@sentry/toolkit-core/mcp-limits";
import { annotateResponseMetric } from "../metrics";
import { getGrantScopeViolation } from "../oauth/resource-scope";
import {
  ACCESS_METHOD_ATTRIBUTE,
  getOAuthGrantLifecycleTelemetry,
  getOAuthGrantTelemetry,
  OAUTH_GRANT_REVOKED_REASON_ATTRIBUTE,
  resolveUpstreamKind,
  setRequestTelemetry,
  UPSTREAM_KIND_ATTRIBUTE,
} from "../oauth/telemetry";
import { grantedAccessOf, type WorkerProps } from "../types";
import type { Env } from "../types";
import {
  MCP_RATE_LIMIT_EXCEEDED_MESSAGE,
  checkRateLimit,
} from "../utils/rate-limiter";
import { setSentryUserFromRequest } from "../utils/sentry-user";
import {
  UTM_SOURCE_ATTRIBUTE,
  resolveUtmSourceFromRequest,
} from "./attribution";
import { resolveClientFamily } from "./client-family";
import { createKvTipHistory } from "./tip-history";
import { verifyConstraintsAccess } from "./constraint-utils";

/**
 * ExecutionContext with OAuth props injected by the OAuth provider.
 */
type OAuthExecutionContext = ExecutionContext & {
  props?: Record<string, unknown>;
};

type OAuthMcpContext = {
  kind: "oauth";
  accessToken: string;
  grantedAccess: Set<Access>;
  userId: string;
  clientId: string;
  // Copied from the grant props, which may lack these fields; undefined means
  // absent.
  clientName?: string | undefined;
  tokenConstraintOrganizationSlug?: string | null | undefined;
  tokenConstraintProjectSlug?: string | null | undefined;
  onUpstreamUnauthorized: () => void | Promise<void>;
};

type SentryBearerMcpContext = {
  kind: "sentry-bearer";
  accessToken: string;
  grantedAccess: Set<Access>;
};

type AuthenticatedMcpContext = OAuthMcpContext | SentryBearerMcpContext;

function getAccessGrantedAttributeName(access: string): string {
  return `app.consent.access.${access.replaceAll("-", "_")}.granted`;
}

function escapeAuthenticateHeaderValue(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "")
    .replaceAll("\n", "");
}

/**
 * Extracts the grantId from the wrapper bearer token (format
 * `userId:grantId:secret`, validated by the library before our handler runs).
 * Concurrent grants per `(userId, clientId)` mean a clientId-based lookup
 * cannot safely identify the request's own grant.
 */
export function getRequestGrantId(request: Request): string | null {
  const auth = request.headers.get("Authorization");
  if (!auth) return null;
  const token = auth.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return null;
  const parts = token.split(":");
  if (parts.length !== 3) return null;
  return parts[1] || null;
}

type GrantRevokedReason =
  | "stale_props_no_refresh"
  | "upstream_rejected"
  | "upstream_rejected_in_use";

function logGrantReauthorization(
  reason: GrantRevokedReason,
  userId: string,
  clientId: string,
  clientFamily: string,
  grantId: string | null,
  lifecycleTelemetry: Record<string, string>,
): void {
  logWarn("OAuth grant rejected for reauthorization", {
    loggerScope: ["cloudflare", "mcp-handler"],
    extra: {
      [OAUTH_GRANT_REVOKED_REASON_ATTRIBUTE]: reason,
      "app.client.family": clientFamily,
      userId,
      clientId,
      ...getOAuthGrantTelemetry(grantId),
      ...lifecycleTelemetry,
    },
  });
}

/**
 * Revokes the OAuth grant for the current request in the background, then
 * returns a 401 response prompting re-authorization.
 */
function revokeStaleGrant(
  ctx: ExecutionContext,
  env: Env,
  userId: string,
  clientId: string,
  grantId: string | null,
  logLabel: string,
  revokeReason: Exclude<GrantRevokedReason, "upstream_rejected_in_use">,
  clientFamily: string,
  lifecycleTelemetry: Record<string, string>,
  errorDescription = "Token requires re-authorization",
): Response {
  if (grantId) {
    Sentry.metrics.count("app.oauth.grant_revoked", 1, {
      attributes: {
        [OAUTH_GRANT_REVOKED_REASON_ATTRIBUTE]: revokeReason,
        "app.client.family": clientFamily,
        ...lifecycleTelemetry,
      },
    });
  }

  logGrantReauthorization(
    revokeReason,
    userId,
    clientId,
    clientFamily,
    grantId,
    lifecycleTelemetry,
  );

  ctx.waitUntil(
    (async () => {
      if (!grantId) {
        // Without a grantId, falling back to clientId-based lookup would
        // risk revoking another active session. Log and skip — the user
        // will still see the 401 and re-auth, just leaving the stale grant
        // behind to expire naturally (refreshTokenTTL = 30d).
        logWarn(`Cannot revoke ${logLabel} without grantId`, {
          loggerScope: ["cloudflare", "mcp-handler"],
          extra: { clientId, userId },
        });
        return;
      }
      try {
        await env.OAUTH_PROVIDER.revokeGrant(grantId, userId);
      } catch (err) {
        logWarn(`Failed to revoke ${logLabel}`, {
          loggerScope: ["cloudflare", "mcp-handler"],
          extra: {
            error: String(err),
            clientId,
            userId,
            ...getOAuthGrantTelemetry(grantId),
          },
        });
      }
    })(),
  );
  return new Response(
    "Your authorization has expired. Please re-authorize to continue using Sentry MCP.",
    {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer realm="Sentry MCP", error="invalid_token", error_description="${escapeAuthenticateHeaderValue(errorDescription)}"`,
      },
    },
  );
}

function formatInvalidAccess(invalid: string[], source: string): string {
  return `${source} provided invalid access: ${invalid.join(", ")}`;
}

/** Returns the first parameter the URL has, so a renamed one still works. */
function firstParam(url: URL, names: readonly string[]): string | undefined {
  return names.find((name) => url.searchParams.has(name));
}

/**
 * Resolves direct-mode access exposure from URL query parameters.
 *
 * Direct requests default to all active access. `access` replaces that set,
 * while `disable-access` removes entries from it. `skills` and
 * `disable-skills`, their names before the rename, still work. Empty or
 * invalid inputs fail before the MCP server is built so direct callers do
 * not silently widen access.
 */
function resolveDirectGrantedAccess(
  url: URL,
):
  | { ok: true; grantedAccess: Set<Access> }
  | { ok: false; response: Response } {
  const accessName = firstParam(url, ["access", "skills"]);
  const disableAccessName = firstParam(url, [
    "disable-access",
    "disable-skills",
  ]);

  let grantedAccess: Set<Access>;
  if (accessName) {
    const { valid, invalid } = parseAccess(url.searchParams.get(accessName));
    if (invalid.length > 0) {
      return {
        ok: false,
        response: new Response(formatInvalidAccess(invalid, accessName), {
          status: 400,
        }),
      };
    }
    if (valid.size === 0) {
      return {
        ok: false,
        response: new Response(
          `${accessName} must include at least one valid access`,
          { status: 400 },
        ),
      };
    }
    grantedAccess = valid;
  } else {
    grantedAccess = new Set(ACTIVE_ACCESS);
  }

  const disableAccessParam = disableAccessName
    ? url.searchParams.get(disableAccessName)
    : null;
  if (disableAccessName && disableAccessParam) {
    const { valid, invalid } = parseAccess(disableAccessParam);
    if (invalid.length > 0) {
      return {
        ok: false,
        response: new Response(
          formatInvalidAccess(invalid, disableAccessName),
          {
            status: 400,
          },
        ),
      };
    }
    for (const access of valid) {
      grantedAccess.delete(access);
    }
    if (grantedAccess.size === 0) {
      return {
        ok: false,
        response: new Response(
          `${disableAccessName} removed all available access; at least one access must remain enabled`,
          { status: 400 },
        ),
      };
    }
  }

  return { ok: true, grantedAccess };
}

/**
 * Builds a direct MCP request context from an explicit upstream Sentry token.
 *
 * This bypasses OAuth entirely: no grant props, token validation, token
 * storage, upstream refresh, or grant revocation are used for direct mode.
 */
export async function handleSentryBearerMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  accessToken: string,
): Promise<Response> {
  const access = resolveDirectGrantedAccess(new URL(request.url));
  if (!access.ok) {
    return access.response;
  }

  return await handleAuthenticatedMcpRequest(request, env, ctx, {
    kind: "sentry-bearer",
    accessToken,
    grantedAccess: access.grantedAccess,
  });
}

/**
 * Shared MCP server builder for OAuth-backed and direct-token requests.
 *
 * OAuth mode verifies URL constraints and owns upstream-401 grant revocation.
 * Direct mode only parses URL constraints into context and leaves upstream
 * token validity, refresh, and revocation to the caller/provider.
 */
function scopedTokenMismatchResponse(message: string): Response {
  return new Response(message, {
    status: 401,
    headers: {
      "WWW-Authenticate": `Bearer error="invalid_token", error_description="${message.replace(/"/g, "'")}"`,
    },
  });
}

async function handleAuthenticatedMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  auth: AuthenticatedMcpContext,
): Promise<Response> {
  const url = new URL(request.url);

  // Parse constraints from URL pattern /mcp/:org?/:project?
  const pattern = new URLPattern({ pathname: "/mcp/:org?/:project?" });
  const result = pattern.exec(url);

  if (!result) {
    return new Response("Not found", { status: 404 });
  }

  const { groups } = result.pathname;
  const organizationSlug = groups["org"] || null;
  const projectSlug = groups["project"] || null;

  // Check for experimental mode query parameter
  const isExperimentalMode = url.searchParams.get("experimental") === "1";

  // Read utm_source for attribution tracking (header preferred, query fallback)
  const utmSource = resolveUtmSourceFromRequest(request, url);

  const sentryHost = env.SENTRY_HOST || "sentry.io";
  const clientFamily = resolveClientFamily(request.headers.get("user-agent"));
  const { ip_address: userIpAddress } = setSentryUserFromRequest(
    request,
    auth.kind === "oauth" ? auth.userId : undefined,
  );

  const activeSpan = Sentry.getActiveSpan();
  activeSpan?.setAttribute("app.transport", "http");
  activeSpan?.setAttribute("app.server.distribution", "cloud");
  setRequestTelemetry({
    [ACCESS_METHOD_ATTRIBUTE]:
      auth.kind === "oauth" ? "mcp_grant" : "sentry_access",
    [UPSTREAM_KIND_ATTRIBUTE]: resolveUpstreamKind(auth.accessToken),
  });
  activeSpan?.setAttribute("app.server.mode.experimental", isExperimentalMode);
  if (utmSource) {
    activeSpan?.setAttribute(UTM_SOURCE_ATTRIBUTE, utmSource);
  }

  if (auth.kind === "oauth") {
    const grantedAccess = [...auth.grantedAccess].sort((a, b) =>
      a.localeCompare(b),
    );
    for (const access of grantedAccess) {
      activeSpan?.setAttribute(getAccessGrantedAttributeName(access), true);
    }
  }

  const rateLimitConfig =
    auth.kind === "oauth"
      ? {
          identifier: auth.userId,
          keyPrefix: "mcp:user" as const,
          scope: "user" as const,
        }
      : {
          identifier: auth.accessToken,
          keyPrefix: "mcp:sentry-token" as const,
          scope: "sentry_access" as const,
        };
  const rateLimitResult = await checkRateLimit(
    rateLimitConfig.identifier,
    env.MCP_USER_RATE_LIMITER ?? env.MCP_RATE_LIMITER,
    {
      keyPrefix: rateLimitConfig.keyPrefix,
      errorMessage: MCP_RATE_LIMIT_EXCEEDED_MESSAGE,
    },
  );

  if (!rateLimitResult.allowed) {
    return annotateResponseMetric(
      new Response(rateLimitResult.errorMessage, {
        status: 429,
      }),
      {
        responseReason: "local_rate_limit",
        rateLimitScope: rateLimitConfig.scope,
      },
    );
  }

  if (auth.kind === "oauth") {
    // The token audience covers every /mcp path; the org/project scope the
    // user authorized lives in the grant props. A token used outside that
    // scope is invalid for this resource (RFC 6750 §3.1 `invalid_token`), so
    // the client signs in again for the URL it is calling.
    const violation = getGrantScopeViolation(
      {
        organizationSlug: auth.tokenConstraintOrganizationSlug,
        projectSlug: auth.tokenConstraintProjectSlug,
      },
      { organizationSlug, projectSlug },
    );
    if (violation === "organization") {
      return scopedTokenMismatchResponse(
        "This token is scoped to an organization. Use the MCP URL for the organization you authorized.",
      );
    }
    if (violation === "project") {
      return scopedTokenMismatchResponse(
        "This token is scoped to a project. Use the MCP URL that includes that project (for example /mcp/<org>/<project>).",
      );
    }
  }

  const constraints =
    auth.kind === "oauth"
      ? await (async () => {
          const verification = await verifyConstraintsAccess(
            { organizationSlug, projectSlug },
            {
              accessToken: auth.accessToken,
              sentryHost,
              cache: {
                kv: env.MCP_CACHE,
                userId: auth.userId,
                waitUntil: (promise) => ctx.waitUntil(promise),
              },
            },
          );

          if (!verification.ok) {
            return new Response(verification.message, {
              status: verification.status ?? 500,
            });
          }

          return verification.constraints;
        })()
      : {
          organizationSlug,
          projectSlug,
          regionUrl: null,
          projectCapabilities: null,
        };

  if (constraints instanceof Response) {
    return constraints;
  }

  const serverContext: ServerContext = {
    ...(auth.kind === "oauth" && {
      userId: auth.userId,
      clientId: auth.clientId,
      ...(auth.clientName !== undefined && { clientName: auth.clientName }),
      onUpstreamUnauthorized: auth.onUpstreamUnauthorized,
      ...(auth.userId && {
        tipHistory: createKvTipHistory({
          kv: env.MCP_CACHE,
          userId: auth.userId,
          waitUntil: (promise) => ctx.waitUntil(promise),
        }),
      }),
    }),
    ...(userIpAddress !== undefined && { userIpAddress }),
    clientFamily,
    utmSource,
    accessToken: auth.accessToken,
    grantedAccess: auth.grantedAccess,
    constraints,
    sentryHost,
    ...(env.MCP_URL !== undefined && { mcpUrl: env.MCP_URL }),
    experimentalMode: isExperimentalMode,
    transport: "http",
    distribution: "cloud",
  };

  // Bound the body once for every lane the SDK handler may route to.
  const boundedRequest = await boundMcpRequestBody(request);
  if (boundedRequest instanceof Response) {
    return boundedRequest;
  }

  // MCP 2025-11-25 Streamable HTTP: servers MUST validate the Origin header
  // to prevent DNS rebinding. Permit only the hostname serving this
  // authenticated endpoint; requests without an Origin proceed.
  const originRejection = originValidationResponse(boundedRequest, [
    url.hostname,
  ]);
  if (originRejection) {
    return originRejection;
  }

  // The handler requires a factory and creates a fresh server for every
  // request. Context remains request-scoped through tool closures. 2025-era
  // requests take the SDK's stateless legacy lane, which answers GET and
  // DELETE with 405.
  return await createMcpHandler(
    () =>
      buildServer({
        context: serverContext,
        experimentalMode: isExperimentalMode,
      }),
    { maxRequestBodySize: MAX_MCP_REQUEST_BODY_BYTES },
  ).fetch(boundedRequest);
}

/**
 * Main request handler that:
 * 1. Extracts auth props from ExecutionContext
 * 2. Applies per-user rate limiting for authenticated traffic
 * 3. Parses org/project constraints from URL
 * 4. Verifies user has access to the constraints
 * 5. Builds complete ServerContext
 * 6. Creates and configures MCP server per-request (context captured in closures)
 * 7. Runs MCP handler
 */
const mcpHandler = {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    // Extract OAuth props from ExecutionContext (set by OAuth provider)
    const oauthCtx = ctx as OAuthExecutionContext;

    if (!oauthCtx.props) {
      throw new Error("No authentication context available");
    }

    const rawProps = oauthCtx.props as Partial<WorkerProps>;

    const userId = rawProps.id as string;
    const accessToken = rawProps.accessToken as string;
    const clientId = rawProps.clientId as string;
    const clientName = rawProps.clientName;
    const clientFamily = resolveClientFamily(request.headers.get("user-agent"));
    const requestGrantId = getRequestGrantId(request);
    const lifecycleTelemetry = getOAuthGrantLifecycleTelemetry(rawProps);
    setSentryUserFromRequest(request, userId);

    // Parse and validate granted access (primary authorization method)
    // Legacy tokens without granted access are no longer supported
    const rawGrantedAccess = grantedAccessOf(rawProps);
    if (!rawGrantedAccess) {
      logWarn("Legacy token without grantedAccess detected - revoking grant", {
        loggerScope: ["cloudflare", "mcp-handler"],
        extra: { clientId, userId },
      });
      return revokeStaleGrant(
        ctx,
        env,
        userId,
        clientId,
        requestGrantId,
        "legacy grant",
        "stale_props_no_refresh",
        clientFamily,
        lifecycleTelemetry,
      );
    }

    // Attribute values avoid sensitive substrings (token/bearer/auth/credentials)
    // so Sentry's default PII scrubber doesn't replace them with "[Filtered]".
    if (!rawProps.refreshToken) {
      return revokeStaleGrant(
        ctx,
        env,
        userId,
        clientId,
        requestGrantId,
        "stale grant (missing refresh token)",
        "stale_props_no_refresh",
        clientFamily,
        lifecycleTelemetry,
      );
    }

    if (rawProps.upstreamTokenInvalid) {
      return revokeStaleGrant(
        ctx,
        env,
        userId,
        clientId,
        requestGrantId,
        "stale grant (invalid upstream token)",
        "upstream_rejected",
        clientFamily,
        lifecycleTelemetry,
        "Upstream authorization is no longer valid",
      );
    }

    const grantedAccess = rawGrantedAccess.map((access) =>
      access === "preprod" ? "inspect" : access,
    );
    const { valid: validAccess, invalid: invalidAccess } =
      parseAccess(grantedAccess);

    if (invalidAccess.length > 0) {
      logWarn("Ignoring invalid access from OAuth provider", {
        loggerScope: ["cloudflare", "mcp-handler"],
        extra: {
          invalidAccess,
        },
      });
    }

    // Validate that at least one valid access was granted
    if (validAccess.size === 0) {
      logWarn("Authorization rejected: No valid access in token", {
        loggerScope: ["cloudflare", "mcp-handler"],
        extra: {
          clientId,
          userId: rawProps.id,
          rawGrantedAccess,
          rawGrantedAccessType: typeof rawGrantedAccess,
          rawGrantedAccessIsArray: Array.isArray(rawGrantedAccess),
        },
      });
      return new Response(
        "Authorization failed: No valid access was granted. Please re-authorize and select at least one permission.",
        { status: 400 },
      );
    }

    let upstreamUnauthorizedHandled = false;

    return await handleAuthenticatedMcpRequest(request, env, ctx, {
      kind: "oauth",
      userId,
      clientId,
      clientName,
      accessToken,
      grantedAccess: validAccess,
      tokenConstraintOrganizationSlug: rawProps.constraintOrganizationSlug,
      tokenConstraintProjectSlug: rawProps.constraintProjectSlug,
      onUpstreamUnauthorized: () => {
        if (upstreamUnauthorizedHandled) return;
        upstreamUnauthorizedHandled = true;
        if (!requestGrantId) {
          logWarn("Cannot revoke grant after upstream 401 without grantId", {
            loggerScope: ["cloudflare", "mcp-handler"],
            extra: { clientId, userId },
          });
          return;
        }
        Sentry.metrics.count("app.oauth.grant_revoked", 1, {
          attributes: {
            [OAUTH_GRANT_REVOKED_REASON_ATTRIBUTE]: "upstream_rejected_in_use",
            "app.client.family": clientFamily,
            ...lifecycleTelemetry,
          },
        });
        logGrantReauthorization(
          "upstream_rejected_in_use",
          userId,
          clientId,
          clientFamily,
          requestGrantId,
          lifecycleTelemetry,
        );
        ctx.waitUntil(
          (async () => {
            try {
              await env.OAUTH_PROVIDER.revokeGrant(requestGrantId, userId);
            } catch (err) {
              logWarn("Failed to revoke grant after upstream 401", {
                loggerScope: ["cloudflare", "mcp-handler"],
                extra: {
                  error: String(err),
                  clientId,
                  userId,
                  ...getOAuthGrantTelemetry(requestGrantId),
                },
              });
            }
          })(),
        );
      },
    });
  },
} satisfies ExportedHandler<Env>;

export default mcpHandler;
