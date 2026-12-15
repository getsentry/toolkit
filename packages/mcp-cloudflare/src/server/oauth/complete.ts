import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { getScopesForSkills, parseSkills } from "@sentry/mcp-core/skills";
import { logWarn } from "@sentry/mcp-core/telem/logging";
import type { z } from "zod";
import { resolveClientFamilyFromName } from "../lib/client-family";
import type { Env, WorkerProps } from "../types";
import { setSentryUserFromRequest } from "../utils/sentry-user";
import type { TokenResponseSchema } from "./constants";
import {
  appendAuthorizationResponseIss,
  getAuthorizationServerIssuer,
} from "./helpers";
import { parseResourceMcpConstraints } from "./resource-scope";
import {
  CLIENT_REGISTRATION_METHOD_ATTRIBUTE,
  getClientRegistrationMethodTelemetry,
} from "./telemetry";

/**
 * Extended AuthRequest that includes skills and resource parameter
 */
export interface AuthRequestWithSkills extends AuthRequest {
  skills?: unknown; // Skill-based authorization system
  resource?: string;
}

export type UpstreamTokenResponse = z.infer<typeof TokenResponseSchema>;

function getUpstreamTokenExpiryTimestamp(payload: {
  expires_at: string;
  expires_in: number;
}): number {
  const parsed = new Date(payload.expires_at).getTime();
  return Number.isFinite(parsed)
    ? parsed
    : Date.now() + payload.expires_in * 1000;
}

/**
 * Parse the space-delimited `scope` from Sentry's token response (RFC 6749
 * §5.1) into a sorted list. Returns undefined when Sentry omitted it so we
 * don't record an empty list that looks like "no scopes granted".
 */
function parseUpstreamScopes(scope: string | undefined): string[] | undefined {
  if (typeof scope !== "string") {
    return undefined;
  }
  return [...new Set(scope.split(/\s+/).filter(Boolean))].sort();
}

function getUpstreamUserLabel(payload: {
  user: { name: string | null; email?: string | null | undefined; id: string };
}): string {
  return payload.user.name ?? payload.user.email ?? payload.user.id;
}

/**
 * Issues the MCP grant for an approved consent and redirects the browser back
 * to the MCP client. The upstream token comes from the callback, which ran
 * before the user approved.
 */
export async function completeApprovedAuthorization({
  env,
  request,
  oauthReqInfo,
  upstream,
  clientName,
  headers,
}: {
  env: Env;
  request: Request;
  oauthReqInfo: AuthRequestWithSkills;
  upstream: UpstreamTokenResponse;
  clientName: string | undefined;
  headers: Headers;
}): Promise<Response> {
  const { valid: validSkills, invalid: invalidSkills } = parseSkills(
    oauthReqInfo.skills,
  );

  if (invalidSkills.length > 0) {
    logWarn("OAuth approval received invalid skill names", {
      loggerScope: ["cloudflare", "oauth", "authorize"],
      extra: {
        clientId: oauthReqInfo.clientId,
        invalidSkills,
      },
    });
  }

  if (validSkills.size === 0) {
    logWarn("OAuth authorization rejected: No valid skills selected", {
      loggerScope: ["cloudflare", "oauth", "authorize"],
      extra: {
        clientId: oauthReqInfo.clientId,
        receivedSkills: oauthReqInfo.skills,
      },
    });
    return new Response(
      "Authorization failed: You must select at least one valid permission to continue.",
      { status: 400, headers: { "Content-Type": "text/plain; charset=UTF-8" } },
    );
  }

  // Scopes derived from skills - for backward compatibility with old MCP
  // clients that don't support grantedSkills and only understand grantedScopes
  const grantedScopes = await getScopesForSkills(validSkills);
  const grantedSkills = [...validSkills];

  const resourceScope = parseResourceMcpConstraints(
    typeof oauthReqInfo.resource === "string"
      ? oauthReqInfo.resource
      : undefined,
  );

  const accessTokenExpiresAt = getUpstreamTokenExpiryTimestamp(upstream);

  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: oauthReqInfo,
    userId: upstream.user.id,
    metadata: {
      label: getUpstreamUserLabel(upstream),
    },
    scope: oauthReqInfo.scope,
    // Default revokes every existing grant for (userId, clientId), which
    // cascades a sign-out to every other concurrent session of the same
    // user — common when Claude Code processes share DCR credentials
    // across project folders. Our props don't drift between re-auths in a
    // way that would require server-forced single-grant semantics, so
    // allow concurrent grants instead. See issue #924.
    revokeExistingGrants: false,
    // Props are available via ExecutionContext.props in the MCP handler
    props: {
      // OAuth standard fields
      id: upstream.user.id,

      // Sentry-specific fields
      accessToken: upstream.access_token,
      refreshToken: upstream.refresh_token,
      // Cache upstream expiry so future refresh grants can avoid
      // unnecessary upstream refresh calls when still valid
      accessTokenExpiresAt,
      sessionStartedAt: Date.now(),
      upstreamExpiresAt: accessTokenExpiresAt,
      clientId: oauthReqInfo.clientId,
      clientName,
      scope: oauthReqInfo.scope.join(" "),
      grantedScopes: [...grantedScopes],
      // Scopes Sentry actually granted on the upstream token (from the token
      // response), which can differ from the skill-derived grantedScopes
      upstreamScopes: parseUpstreamScopes(upstream.scope),
      grantedSkills, // Primary authorization method

      constraintOrganizationSlug: resourceScope?.organizationSlug ?? null,
      constraintProjectSlug: resourceScope?.projectSlug ?? null,

      // Note: sentryHost and mcpUrl come from env, not OAuth props
    } as WorkerProps,
  });

  setSentryUserFromRequest(request, upstream.user.id);
  // The consent page is browser-navigated, so the User-Agent is the user's
  // browser, not the MCP client. Derive client family from the registered
  // client_name.
  const clientFamily = resolveClientFamilyFromName(clientName);
  const registrationMethodTelemetry = getClientRegistrationMethodTelemetry(
    oauthReqInfo.clientId,
  );
  Sentry.getActiveSpan()?.setAttribute(
    CLIENT_REGISTRATION_METHOD_ATTRIBUTE,
    registrationMethodTelemetry[CLIENT_REGISTRATION_METHOD_ATTRIBUTE],
  );
  Sentry.metrics.count("app.oauth.callback_completed", 1, {
    attributes: {
      "app.client.family": clientFamily,
      ...registrationMethodTelemetry,
    },
  });
  for (const skill of grantedSkills) {
    Sentry.metrics.count("app.consent.skill_granted", 1, {
      attributes: {
        "app.consent.skill": skill,
        "app.client.family": clientFamily,
      },
    });
  }

  // RFC 9207: workers-oauth-provider does not emit `iss` on authorization
  // responses. Append the canonical origin-level issuer so clients that
  // validate `iss` against PRM/root AS metadata can mix-up-protect the code.
  const responseHeaders = new Headers(headers);
  responseHeaders.set(
    "location",
    appendAuthorizationResponseIss(
      redirectTo,
      getAuthorizationServerIssuer(request.url),
    ),
  );
  return new Response(null, { status: 302, headers: responseHeaders });
}
