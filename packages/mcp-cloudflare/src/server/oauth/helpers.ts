import {
  GrantType,
  OAuthError,
  type TokenExchangeCallbackOptions,
  type TokenExchangeCallbackResult,
} from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import {
  ApiClientError,
  ApiRateLimitError,
  ApiServerError,
  SentryApiService,
} from "@sentry/mcp-core/api-client";
import { logIssue, logWarn } from "@sentry/mcp-core/telem/logging";
import type { z } from "zod";
import type { WorkerProps } from "../types";
import { setSentryUserFromRequest } from "../utils/sentry-user";
import { SUPPORTED_PROMPT_VALUES, TokenResponseSchema } from "./constants";
import {
  getGrantScopeViolation,
  parseResourceMcpConstraints,
} from "./resource-scope";
import {
  getClientRegistrationMethodTelemetry,
  getOAuthGrantLifecycleTelemetry,
  OAUTH_GRANT_SHAPE_ATTRIBUTE,
  OAUTH_PROBE_REASON_ATTRIBUTE,
  OAUTH_PROBE_STATUS_CODE_ATTRIBUTE,
  OAUTH_REFRESH_OUTCOME_ATTRIBUTE,
} from "./telemetry";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

type OAuthFailureDetails = {
  message: string;
  status: number;
  shouldLogIssue: boolean;
};

const userFailure = (message: string, status = 400): OAuthFailureDetails => ({
  message,
  status,
  shouldLogIssue: false,
});

const systemFailure = (message: string, status = 502): OAuthFailureDetails => ({
  message,
  status,
  shouldLogIssue: true,
});

export function getOAuthCallbackFailureDetails({
  oauthError,
}: {
  oauthError?: string;
}): OAuthFailureDetails {
  switch (oauthError) {
    case "access_denied":
      return userFailure(
        "Authorization was denied. Please try again if you want to continue connecting your account.",
      );
    case "invalid_request":
      return userFailure(
        "The authorization request was rejected. Please try again.",
      );
    case "temporarily_unavailable":
      return systemFailure(
        "Sentry OAuth is temporarily unavailable. Please try again shortly.",
        503,
      );
    case "server_error":
      return systemFailure(
        "Sentry OAuth encountered an internal error. Please try again.",
      );
    case "invalid_scope":
      return systemFailure(
        "The requested permissions were invalid. Please try again.",
      );
    case "invalid_client":
    case "unauthorized_client":
    case "unsupported_response_type":
      return systemFailure(
        "There was an internal configuration issue completing authentication. Please try again later.",
        500,
      );
    default:
      return systemFailure(
        "There was an internal error authenticating your account. Please try again shortly.",
      );
  }
}

export const ACCESS_DENIED_DESCRIPTION =
  "The user denied the authorization request";

/**
 * Maps an upstream authorization callback error to the RFC 6749 §4.1.2.1
 * error relayed to the MCP client.
 *
 * Only codes that describe the user or the authorization server, not the
 * client's own request, pass through: `access_denied`, `server_error`, and
 * `temporarily_unavailable`. Every other code describes our upstream request
 * (scopes, client credentials, response type), so relaying it would blame the
 * MCP client for our configuration; those become `server_error`. Descriptions
 * are fixed so upstream text never reaches the client.
 */
export function getClientAuthorizationError(upstreamError: string): {
  code: string;
  description: string;
} {
  switch (upstreamError) {
    case "access_denied":
      return {
        code: "access_denied",
        description: ACCESS_DENIED_DESCRIPTION,
      };
    case "temporarily_unavailable":
      return {
        code: "temporarily_unavailable",
        description:
          "The upstream authorization server is temporarily unavailable",
      };
    default:
      return {
        code: "server_error",
        description: "The upstream authorization server returned an error",
      };
  }
}

export function getTokenExchangeFailureDetails({
  oauthError,
}: {
  // Forwarded from parsed upstream responses; undefined means absent.
  oauthError?: string | undefined;
}): OAuthFailureDetails {
  switch (oauthError) {
    case "access_denied":
      return userFailure(
        "Authorization was denied. Please try again if you want to continue connecting your account.",
      );
    case "temporarily_unavailable":
      return systemFailure(
        "Sentry OAuth is temporarily unavailable. Please try again shortly.",
        503,
      );
    case "server_error":
      return systemFailure(
        "Sentry OAuth encountered an internal error. Please try again.",
      );
    case "invalid_request":
      return systemFailure(
        "The authorization request was rejected. Please try again.",
      );
    case "invalid_grant":
      // Sentry's token endpoint returns only the error code, never an
      // error_description, so an expired or replayed code cannot be told
      // apart from a redirect_uri or PKCE mismatch. Treat all of them as a
      // reconnect prompt; the warning log keeps the volume queryable.
      return userFailure(
        "The authorization code was invalid or expired. Please try connecting your account again.",
      );
    case "invalid_scope":
      return systemFailure(
        "The requested permissions were invalid. Please try again.",
      );
    case "invalid_client":
    case "unauthorized_client":
    case "unsupported_grant_type":
      return systemFailure(
        "There was an internal configuration issue completing authentication. Please try again later.",
        500,
      );
    default:
      return systemFailure(
        "There was an internal error authenticating your account. Please try again shortly.",
      );
  }
}

export function createOAuthFailureResponse({
  title = "Authentication Failed",
  message,
  status,
  oauthError,
  eventId,
}: {
  title?: string;
  message: string;
  status: number;
  // Forwarded from upstream errors and logIssue(); undefined means absent.
  oauthError?: string | undefined;
  eventId?: string | undefined;
}): Response {
  const details = [
    oauthError
      ? `<p><strong>OAuth Error:</strong> ${escapeHtml(oauthError)}</p>`
      : "",
    eventId
      ? `<p><strong>Event ID:</strong> <code>${escapeHtml(eventId)}</code></p>`
      : "",
  ].join("");

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
    <style>
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #0f172a;
        color: #e2e8f0;
      }
      main {
        max-width: 640px;
        margin: 10vh auto;
        padding: 32px 24px;
        background: #111827;
        border: 1px solid #334155;
        border-radius: 16px;
        box-shadow: 0 20px 40px rgba(0, 0, 0, 0.35);
      }
      h1 {
        margin: 0 0 16px;
        font-size: 1.75rem;
      }
      p {
        line-height: 1.6;
      }
      code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
        font-size: 0.95em;
      }
      .details {
        margin-top: 24px;
        padding-top: 16px;
        border-top: 1px solid #334155;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      <p>If the issue persists, try again or contact support.</p>
      <div class="details">${details}</div>
    </main>
  </body>
</html>`;

  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

type ParsedUpstreamOAuthError = {
  error?: string;
  errorDescription?: string;
};

type StoredGrantProps = Record<string, unknown> & Partial<WorkerProps>;

function parseUpstreamOAuthError(
  responseText: string,
  contentType: string | null,
): ParsedUpstreamOAuthError {
  if (!contentType?.includes("application/json")) {
    return {};
  }

  try {
    const parsed = JSON.parse(responseText) as {
      error?: unknown;
      error_description?: unknown;
    };

    return {
      ...(typeof parsed.error === "string" && { error: parsed.error }),
      ...(typeof parsed.error_description === "string" && {
        errorDescription: parsed.error_description,
      }),
    };
  } catch {
    return {};
  }
}

// `login` is honored on a best-effort basis but not advertised: Sentry shows
// the signed-in account with Switch account, it does not force re-authentication.
const ACCOUNT_PROMPT_VALUES = new Set<string>([
  ...SUPPORTED_PROMPT_VALUES,
  "login",
]);

/**
 * Whether a client's space-delimited OIDC `prompt` asks to show the account or
 * consent step instead of reusing the current Sentry session silently.
 */
export function promptRequestsAccountSelection(
  prompt: string | null | undefined,
): boolean {
  return (prompt ?? "")
    .split(" ")
    .some((value) => ACCOUNT_PROMPT_VALUES.has(value));
}

// An identity provider name, never a URL or free text.
const IDP_HINT_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Reads a client's `idp_hint` (sign in through this identity provider) for
 * forwarding to Sentry, which decides what each value does. A missing,
 * repeated (RFC 6749 §3.1) or malformed hint is dropped, so the flow runs as
 * if the client sent none.
 */
export function parseIdpHint(values: string[]): string | undefined {
  if (values.length !== 1) return undefined;
  const value = values[0];
  return value !== undefined && IDP_HINT_PATTERN.test(value)
    ? value
    : undefined;
}

/**
 * Constructs an authorization URL for Sentry.
 *
 * `force_prompt` makes Sentry show its consent step, with the signed-in user
 * and Switch account, even when this user already approved the app.
 * `idp_hint` asks Sentry to sign the user in through that identity provider.
 */
export function getUpstreamAuthorizeUrl({
  upstream_url,
  client_id,
  scope,
  redirect_uri,
  state,
  force_prompt = false,
  idp_hint,
}: {
  upstream_url: string;
  client_id: string;
  scope: string;
  redirect_uri: string;
  state?: string;
  force_prompt?: boolean;
  idp_hint?: string | undefined;
}) {
  const upstream = new URL(upstream_url);
  upstream.searchParams.set("client_id", client_id);
  upstream.searchParams.set("redirect_uri", redirect_uri);
  upstream.searchParams.set("scope", scope);
  if (state) upstream.searchParams.set("state", state);
  upstream.searchParams.set("response_type", "code");
  if (force_prompt) upstream.searchParams.set("force_prompt", "1");
  if (idp_hint) upstream.searchParams.set("idp_hint", idp_hint);
  return upstream.href;
}

/**
 * Exchanges an authorization code for an access token from Sentry.
 */
export async function exchangeCodeForAccessToken({
  client_id,
  client_secret,
  code,
  upstream_url,
  redirect_uri,
}: {
  code: string | undefined;
  upstream_url: string;
  client_secret: string;
  client_id: string;
  redirect_uri?: string;
}): Promise<[z.infer<typeof TokenResponseSchema>, null] | [null, Response]> {
  if (!code) {
    logWarn("[oauth] Missing code in token exchange", {
      contexts: {
        oauth: {
          client_id,
          hasRedirectUri: !!redirect_uri,
          redirectUri: redirect_uri,
        },
      },
      loggerScope: ["cloudflare", "oauth", "callback"],
    });
    return [
      null,
      createOAuthFailureResponse({
        message:
          "The authorization callback did not include an authorization code.",
        status: 400,
      }),
    ] as const;
  }

  const resp = await fetch(upstream_url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Sentry MCP Cloudflare",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id,
      client_secret,
      code,
      ...(redirect_uri ? { redirect_uri } : {}),
    }).toString(),
  });
  if (!resp.ok) {
    const responseText = await resp.text();
    const contentType = resp.headers.get("Content-Type");
    const upstreamError = parseUpstreamOAuthError(responseText, contentType);
    const failure = getTokenExchangeFailureDetails({
      oauthError: upstreamError.error,
    });
    const logOptions = {
      contexts: {
        oauth: {
          client_id,
          status: resp.status,
          statusText: resp.statusText,
          hasRedirectUri: !!redirect_uri,
          redirectUri: redirect_uri,
          upstreamError: upstreamError.error,
          hasUpstreamErrorDescription: !!upstreamError.errorDescription,
          contentType,
        },
      },
      extra: {
        responseBodyPreview: responseText.slice(0, 1000),
      },
      fingerprint: ["oauth-token-exchange", upstreamError.error ?? "unknown"],
      tags: {
        oauth_error: upstreamError.error ?? "unknown",
        oauth_status: String(resp.status),
      },
      loggerScope: ["cloudflare", "oauth", "callback"],
    } as const;
    let eventId: string | undefined;
    if (failure.shouldLogIssue) {
      eventId = logIssue(
        "[oauth] Failed to exchange code for access token",
        logOptions,
      );
    } else {
      logWarn("[oauth] Failed to exchange code for access token", logOptions);
    }
    return [
      null,
      createOAuthFailureResponse({
        message: failure.message,
        status: failure.status,
        oauthError: upstreamError.error,
        eventId,
      }),
    ] as const;
  }

  try {
    const body = await resp.json();
    const output = TokenResponseSchema.parse(body);
    return [output, null];
  } catch (e) {
    const eventId = logIssue(
      new Error("Failed to parse token response", {
        cause: e,
      }),
      {
        contexts: {
          oauth: {
            client_id,
          },
        },
        loggerScope: ["cloudflare", "oauth", "callback"],
      },
    );
    return [
      null,
      createOAuthFailureResponse({
        message:
          "There was an internal error authenticating your account and retrieving an access token. Please try again.",
        status: 500,
        eventId,
      }),
    ] as const;
  }
}

export type TokenExchangeEnv = {
  SENTRY_HOST?: string;
};

// Values avoid the substring "token" so Sentry's default PII scrubber
// doesn't replace them with "[Filtered]" on ingest.
export type TokenExchangeOutcome =
  | "cached_valid_local"
  | "cached_valid_probed"
  | "upstream_rejected"
  | "verification_indeterminate";

const SAFE_WINDOW_MS = 2 * 60 * 1000; // 2 minutes
const PROBED_ACCESS_TOKEN_TTL_SECONDS = 60 * 60;

function recordTokenExchangeOutcome(
  outcome: TokenExchangeOutcome,
  attributes?: Record<string, string>,
): void {
  Sentry.metrics.count("app.oauth.token_exchange", 1, {
    attributes: {
      [OAUTH_REFRESH_OUTCOME_ATTRIBUTE]: outcome,
      ...attributes,
    },
  });
}

function buildSuccessfulTokenExchangeResult(
  props: Record<string, unknown>,
  accessTokenTTL: number,
): TokenExchangeCallbackResult {
  return {
    newProps: props,
    accessTokenTTL,
  };
}

function buildInvalidGrantTokenExchangeResult(
  props: WorkerProps & Record<string, unknown>,
): TokenExchangeCallbackResult {
  const invalidProps = {
    ...props,
    upstreamTokenInvalid: true,
  } satisfies WorkerProps & Record<string, unknown>;

  return {
    newProps: invalidProps,
    accessTokenProps: invalidProps,
  };
}

type ProbeResult = {
  outcome: TokenExchangeOutcome;
  // ApiError.status may be undefined; readers check `typeof status`.
  status?: number | undefined;
  reason?: "rate_limit" | "server_error" | "unknown";
};

async function probeUpstreamAccessToken(
  props: WorkerProps,
  env: TokenExchangeEnv,
): Promise<ProbeResult> {
  try {
    const api = new SentryApiService({
      accessToken: props.accessToken,
      host: env.SENTRY_HOST || "sentry.io",
    });
    await api.getAuthenticatedUser();
    return { outcome: "cached_valid_probed", status: 200 };
  } catch (error) {
    if (error instanceof ApiRateLimitError) {
      return {
        outcome: "verification_indeterminate",
        status: error.status,
        reason: "rate_limit",
      };
    }

    if (error instanceof ApiServerError) {
      return {
        outcome: "verification_indeterminate",
        status: error.status,
        reason: "server_error",
      };
    }

    if (error instanceof ApiClientError) {
      return { outcome: "upstream_rejected", status: error.status };
    }

    if (typeof error === "object" && error !== null) {
      const status = "status" in error ? error.status : undefined;
      if (typeof status === "number") {
        if (status >= 400 && status < 500) {
          return { outcome: "upstream_rejected", status };
        }
        if (status >= 500) {
          return {
            outcome: "verification_indeterminate",
            status,
            reason: "server_error",
          };
        }
      }
    }

    logIssue(error, {
      loggerScope: ["cloudflare", "oauth", "refresh"],
    });
    return { outcome: "verification_indeterminate", reason: "unknown" };
  }
}

/**
 * The provider sees every MCP URL as its one `/mcp` resource, so it cannot
 * tell when a refresh names an org/project outside the grant's scope. Such a
 * refresh would succeed and hand back a token that `/mcp` keeps rejecting, and
 * MCP clients don't sign in again after a successful refresh. Answer
 * `invalid_grant` instead (RFC 6749 §5.2), which makes the client discard its
 * tokens and authorize the URL it is calling. The provider also revokes the
 * grant, which this client was about to drop anyway.
 */
function assertRefreshWithinGrantScope(
  resource: string | undefined,
  props: StoredGrantProps,
): void {
  if (!resource) {
    return;
  }
  const requested = parseResourceMcpConstraints(resource);
  const violation = getGrantScopeViolation(
    {
      organizationSlug: props.constraintOrganizationSlug,
      projectSlug: props.constraintProjectSlug,
    },
    {
      organizationSlug: requested?.organizationSlug,
      projectSlug: requested?.projectSlug,
    },
  );
  if (violation) {
    throw new OAuthError("invalid_grant", {
      description: `This authorization is scoped to a single ${violation}. Authorize again for the MCP URL you are using.`,
      internal: {
        category: "token-exchange-callback",
        reason: "resource_outside_grant_scope",
      },
    });
  }
}

/**
 * Handles Sentry OAuth token refreshes without ever refreshing upstream
 * (Sentry rotates both tokens on refresh, and the 30-day access token
 * lifetime makes re-auth acceptable).
 *
 * When the token looks valid locally, re-issues with remaining TTL.
 * When the clock says expired, probes upstream to verify before forcing re-auth.
 */
export async function tokenExchangeCallback(
  options: TokenExchangeCallbackOptions,
  env: TokenExchangeEnv,
  request: Request,
  clientFamily: string,
  { requestedResource }: { requestedResource?: string | undefined } = {},
): Promise<TokenExchangeCallbackResult | undefined> {
  if (options.grantType !== GrantType.REFRESH_TOKEN) {
    return undefined;
  }

  const rawProps = options.props as StoredGrantProps;

  setSentryUserFromRequest(request, rawProps.id);

  assertRefreshWithinGrantScope(requestedResource, rawProps);

  if (!rawProps.refreshToken) {
    // Stale grant from before refreshToken was stored in props.
    // The MCP handler will revoke this grant on the next /mcp request.
    return undefined;
  }

  const { upstreamTokenInvalid: _ignoredUpstreamTokenInvalid, ...baseProps } =
    rawProps;

  // Optional fields (accessTokenExpiresAt, grantedScopes, upstreamScopes,
  // grantedAccess) come through `baseProps` unchanged.
  const props = {
    ...baseProps,
    id: rawProps.id as string,
    accessToken: rawProps.accessToken as string,
    refreshToken: rawProps.refreshToken,
    clientId: rawProps.clientId as string,
    scope: rawProps.scope as string,
  } satisfies WorkerProps & Record<string, unknown>;

  const expiresAt = props.accessTokenExpiresAt;
  if (expiresAt && Number.isFinite(expiresAt)) {
    const remainingMs = expiresAt - Date.now();
    if (remainingMs > SAFE_WINDOW_MS) {
      recordTokenExchangeOutcome("cached_valid_local", {
        [OAUTH_GRANT_SHAPE_ATTRIBUTE]: "refreshable",
        "app.client.family": clientFamily,
        ...getClientRegistrationMethodTelemetry(props.clientId),
        ...getOAuthGrantLifecycleTelemetry(props),
      });
      return buildSuccessfulTokenExchangeResult(
        props,
        Math.floor(remainingMs / 1000),
      );
    }
  }

  // Probe upstream to check if the token is actually still valid. Sentry can
  // report invalid/expired bearer tokens here as 400 or 401, so treat any 4xx
  // as an expected probe failure and fall back to re-auth without creating an
  // issue.
  const { outcome, status, reason } = await probeUpstreamAccessToken(
    props,
    env,
  );
  // Metric attribute (not span attribute): Sentry.getActiveSpan() is
  // undefined inside tokenExchangeCallback.
  const outcomeAttributes: Record<string, string> = {
    [OAUTH_GRANT_SHAPE_ATTRIBUTE]: "refreshable",
    "app.client.family": clientFamily,
    ...getClientRegistrationMethodTelemetry(props.clientId),
    ...getOAuthGrantLifecycleTelemetry(props),
  };
  if (typeof status === "number") {
    outcomeAttributes[OAUTH_PROBE_STATUS_CODE_ATTRIBUTE] = String(status);
  }
  if (reason) {
    outcomeAttributes[OAUTH_PROBE_REASON_ATTRIBUTE] = reason;
  }
  switch (outcome) {
    case "cached_valid_probed": {
      recordTokenExchangeOutcome(outcome, outcomeAttributes);
      // Extend the cached expiry by twice the wrapper TTL so the next
      // refresh can take the local fast path instead of re-probing upstream.
      // Any Sentry-side revocation still surfaces on real MCP tool calls,
      // which hit the upstream API directly with the user's access token.
      const nextProps = {
        ...props,
        accessTokenExpiresAt:
          Date.now() + PROBED_ACCESS_TOKEN_TTL_SECONDS * 2 * 1000,
      } satisfies WorkerProps & Record<string, unknown>;
      return buildSuccessfulTokenExchangeResult(
        nextProps,
        PROBED_ACCESS_TOKEN_TTL_SECONDS,
      );
    }
    case "upstream_rejected":
      recordTokenExchangeOutcome(outcome, outcomeAttributes);
      return buildInvalidGrantTokenExchangeResult(props);
    case "verification_indeterminate":
      recordTokenExchangeOutcome(outcome, outcomeAttributes);
      return undefined;
    default:
      return undefined;
  }
}

/**
 * Validates resource parameter per RFC 8707.
 */
export function validateResourceParameter(
  resource: string | undefined,
  requestUrl: string,
): boolean {
  if (resource === "") {
    return false;
  }

  if (!resource) {
    return true;
  }

  // RFC 8707 forbids fragment components entirely. `URL.hash` does not
  // distinguish an empty fragment (`https://host#`) from no fragment, so we
  // reject any raw `#` before parsing.
  if (resource.includes("#")) {
    return false;
  }

  try {
    const resourceUrl = new URL(resource);
    const requestUrlObj = new URL(requestUrl);
    const rawPath =
      resource
        .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "")
        .split(/[?#]/, 1)[0] || "/";

    // Must use same protocol
    if (resourceUrl.protocol !== requestUrlObj.protocol) {
      return false;
    }

    if (resourceUrl.hostname !== requestUrlObj.hostname) {
      return false;
    }

    // Normalize default ports for comparison
    const getPort = (url: URL) =>
      url.port || (url.protocol === "https:" ? "443" : "80");

    if (getPort(resourceUrl) !== getPort(requestUrlObj)) {
      return false;
    }

    // Reject any encoded path characters before URL normalization can collapse them.
    if (rawPath.includes("%")) {
      return false;
    }

    // Use the normalized pathname for the /mcp check so dot segments like
    // /mcp/../evil cannot bypass the prefix validation.
    return (
      resourceUrl.pathname === "/mcp" ||
      resourceUrl.pathname.startsWith("/mcp/")
    );
  } catch {
    return false;
  }
}

/**
 * Canonical MCP authorization-server issuer (RFC 8414).
 *
 * Matches workers-oauth-provider root metadata (`issuer = token endpoint
 * origin`) and PRM `authorization_servers` (also origin). Path-scoped AS
 * metadata is a compatibility shim only — clients that follow RFC 9728 PRM
 * discover this origin-level issuer.
 */
export function getAuthorizationServerIssuer(requestUrl: string | URL): string {
  return new URL(requestUrl).origin;
}

/**
 * RFC 9207: append `iss` to an authorization response redirect URL.
 *
 * Adds the parameter to the query string (response_mode=query) or fragment
 * (response_mode=fragment / implicit). Any existing value is replaced because
 * RFC 9207 requires the response value to equal this server's issuer exactly.
 */
export function appendAuthorizationResponseIss(
  redirectTo: string,
  issuer: string,
): string {
  const hashIndex = redirectTo.indexOf("#");
  if (hashIndex === -1) {
    const url = new URL(redirectTo);
    url.searchParams.set("iss", issuer);
    return url.href;
  }

  const beforeHash = redirectTo.slice(0, hashIndex);
  const fragment = redirectTo.slice(hashIndex + 1);
  const params = new URLSearchParams(fragment);
  params.set("iss", issuer);
  // URLSearchParams encodes spaces as `+`; OAuth fragments typically use `%20`.
  // Our issuer/code/state values don't contain spaces, so this is fine.
  return `${beforeHash}#${params.toString()}`;
}

/**
 * Redirects an OAuth authorization error to a validated client redirect URI
 * per RFC 6749 §4.1.2.1. Includes RFC 9207 `iss` when known.
 */
export function createAuthorizationErrorRedirect(
  redirectUri: string,
  code: string,
  description: string,
  state: string | undefined,
  issuer: string | undefined,
): Response {
  const redirectUrl = new URL(redirectUri);

  redirectUrl.searchParams.set("error", code);
  redirectUrl.searchParams.set("error_description", description);

  if (state) {
    redirectUrl.searchParams.set("state", state);
  }

  if (issuer) {
    redirectUrl.searchParams.set("iss", issuer);
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: redirectUrl.href,
    },
  });
}

/**
 * Creates RFC 8707 error response for invalid resource parameter.
 * Includes RFC 9207 `iss` so clients can mix-up-protect error responses too.
 */
export function createResourceValidationError(
  redirectUri: string,
  state: string | undefined,
  requestUrl: string,
): Response {
  return createAuthorizationErrorRedirect(
    redirectUri,
    "invalid_target",
    "The resource parameter does not match this authorization server",
    state,
    getAuthorizationServerIssuer(requestUrl),
  );
}
