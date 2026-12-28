import OAuthProvider from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { logWarn } from "@sentry/mcp-core/telem/logging";
import { SCOPES } from "../constants";
import app from "./app";
import {
  UTM_SOURCE_ATTRIBUTE,
  resolveUtmSourceFromRequest,
} from "./lib/attribution";
import { resolveClientFamily } from "./lib/client-family";
import { redirectUriHasUserInfo } from "./lib/html-utils";
import { isLoopbackUri } from "./lib/redirect-uri";
import sentryMcpHandler, {
  handleSentryBearerMcpRequest,
} from "./lib/mcp-handler";
import {
  type RateLimitScope,
  annotateTrackedRequestSpan,
  classifyTrackedRoute,
  extractResponseMetricOptions,
  recordResponseMetric,
  stripResponseMetricHeaders,
} from "./metrics";
import { tokenExchangeCallback } from "./oauth";
import { CLIENT_ID_METADATA_DOCUMENTS } from "./oauth/client-metadata";
import {
  LEGACY_RESOURCE_REASONS,
  rebindLegacyResource,
} from "./oauth/legacy-resource";
import {
  canonicalMcpResource,
  getProviderResource,
  readTokenRequestResource,
  withProviderResource,
} from "./oauth/resource";
import {
  ACCESS_METHOD_ATTRIBUTE,
  CLIENT_REGISTRATION_METHOD_ATTRIBUTE,
  resolveAccessMethod,
  SENTRY_BEARER_SCHEME,
  setRequestTelemetry,
  bucketOAuthErrorCode,
  bucketOAuthErrorDescription,
  getOAuthErrorTelemetry,
  OAUTH_ERROR_ATTRIBUTE,
  OAUTH_ERROR_INTERNAL_CATEGORY_ATTRIBUTE,
  OAUTH_ERROR_INTERNAL_REASON_ATTRIBUTE,
  OAUTH_ERROR_REASON_ATTRIBUTE,
  toScrubberSafeSlug,
} from "./oauth/telemetry";
import { patchRootAuthorizationServerMetadata } from "./authorization-server-metadata";
import { createProtectedResourceMetadataResponse } from "./protected-resource-metadata";
import getSentryConfig from "./sentry.config";
import type { Env } from "./types";
import { getClientIp } from "./utils/client-ip";
import {
  addCorsHeaders,
  isPublicMetadataEndpoint,
  stripCorsHeaders,
} from "./utils/cors";
import {
  MCP_RATE_LIMIT_EXCEEDED_MESSAGE,
  checkRateLimit,
} from "./utils/rate-limiter";
import { setSentryUserFromRequest } from "./utils/sentry-user";

const AUTH_PARAM_SEPARATOR = /,\s*(?=[A-Za-z_][A-Za-z0-9_-]*\s*=)/;
const AUTH_CHALLENGE = /^(\S+)(?:\s+(.+))?$/;
const RESOURCE_METADATA_PARAM = /^resource_metadata\s*=/i;
const SENTRY_BEARER_AUTH = /^Sentry-Bearer\s+(\S+)$/i;

type SentryBearerAuth = { matched: false } | { matched: true; token?: string };

/**
 * Detects the direct-token Authorization scheme without consuming normal
 * OAuth `Bearer` tokens. Malformed Sentry-Bearer headers still return
 * `matched: true` without a token so callers can fail directly before OAuth.
 */
function parseSentryBearerAuthorization(
  header: string | null,
): SentryBearerAuth {
  if (!header) {
    return { matched: false };
  }

  const trimmedHeader = header.trim();
  if (!SENTRY_BEARER_SCHEME.test(trimmedHeader)) {
    return { matched: false };
  }

  const match = SENTRY_BEARER_AUTH.exec(trimmedHeader);
  if (!match) {
    return { matched: true };
  }

  return match[1] ? { matched: true, token: match[1] } : { matched: true };
}

function replaceResourceMetadataParam(
  headerValue: string,
  resourceMetadataUrl: string,
): string {
  const match = headerValue.match(AUTH_CHALLENGE);
  if (!match) {
    return headerValue;
  }

  const [, scheme, params = ""] = match;
  const filteredParams = params
    .split(AUTH_PARAM_SEPARATOR)
    .map((param) => param.trim())
    .filter((param) => param && !RESOURCE_METADATA_PARAM.test(param));

  filteredParams.push(`resource_metadata="${resourceMetadataUrl}"`);
  return `${scheme} ${filteredParams.join(", ")}`;
}

/**
 * RFC 9728 §3.1: Patch 401 responses on MCP routes to include a
 * `resource_metadata` parameter in the WWW-Authenticate header so
 * clients can discover the protected-resource metadata endpoint.
 *
 * The underlying OAuth library may already set its own `resource_metadata`
 * pointing at the (path-less) origin metadata URL, which 404s on this
 * deployment. We strip any pre-existing `resource_metadata` parameter and
 * replace it with our path-specific one so the challenge contains exactly
 * one such param, as required by RFC 9110 §11.2.
 */
function patchWwwAuthenticate(response: Response, url: URL): Response {
  if (response.status !== 401 || !url.pathname.startsWith("/mcp")) {
    return response;
  }
  const existing = response.headers.get("WWW-Authenticate");
  if (!existing) {
    return response;
  }
  const resource = canonicalMcpResource(url.origin, url.pathname);
  if (!resource) {
    return response;
  }
  // Carry the dialed query so the metadata names the URL the client uses.
  const prmUrl = `${url.origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}${url.search}`;
  const newResponse = new Response(response.body, response);

  newResponse.headers.set(
    "WWW-Authenticate",
    replaceResourceMetadataParam(existing, prmUrl),
  );
  return newResponse;
}

async function finalizeResponse(
  request: Request,
  url: URL,
  response: Response,
  options?: {
    rateLimitScope?: RateLimitScope;
    responseReason?: "local_rate_limit";
  },
): Promise<Response> {
  const responseMetricOptions = extractResponseMetricOptions(response);
  const responseWithoutMetricHeaders = stripResponseMetricHeaders(response);
  const oauthErrorTelemetry =
    response.status >= 400 &&
    (url.pathname.startsWith("/mcp") || url.pathname.startsWith("/oauth"))
      ? await getOAuthErrorTelemetry(request, responseWithoutMetricHeaders)
      : {};
  const finalized = isPublicMetadataEndpoint(url.pathname)
    ? addCorsHeaders(responseWithoutMetricHeaders)
    : stripCorsHeaders(responseWithoutMetricHeaders);

  const metricOptions = {
    ...responseMetricOptions,
    ...oauthErrorTelemetry,
    ...options,
  };

  annotateTrackedRequestSpan(request, url, finalized, metricOptions);
  recordResponseMetric(request, finalized, {
    ...metricOptions,
  });
  return finalized;
}

/**
 * Moves the 0.x resource of the presented grant or token onto the provider
 * resource and replays the request once. Returns the original response when
 * there is nothing to move or the move fails.
 */
async function replayAfterLegacyRebind(
  request: Request,
  response: Response,
  oAuthProvider: OAuthProvider,
  env: Env,
  ctx: ExecutionContext,
  clientFamily: string,
): Promise<Response> {
  let rebound: Awaited<ReturnType<typeof rebindLegacyResource>>;
  try {
    rebound = await rebindLegacyResource(request, env.OAUTH_KV);
  } catch (error) {
    logWarn("Failed to move a 0.x grant onto the provider resource", {
      loggerScope: ["cloudflare", "oauth", "provider"],
      extra: {
        "app.client.family": clientFamily,
        "error.type": error instanceof Error ? error.name : typeof error,
      },
    });
    return response;
  }
  if (!rebound) {
    return response;
  }
  Sentry.metrics.count("app.oauth.legacy_resource_rebound", 1, {
    attributes: {
      "app.client.family": clientFamily,
      "app.access.rebind.record": rebound,
    },
  });
  return await oAuthProvider.fetch(request, env, ctx);
}

// Wrap OAuth Provider to take control of CORS.
//
// The OAuth provider manages several routes directly and may attach its own
// CORS headers to the responses it handles. We wrap it to:
//   1. Intercept OPTIONS before the library — return our own preflight response.
//   2. Route explicit Sentry-Bearer `/mcp` requests before OAuth.
//   3. Let the library handle the remaining request normally.
//   4. On the way out, apply our CORS policy:
//      - Public metadata endpoints → restrictive read-only CORS (`*`, GET only)
//      - Everything else → strip all CORS headers the library added
const wrappedOAuthProvider = {
  fetch: async (request: Request, env: Env, ctx: ExecutionContext) => {
    const url = new URL(request.url);
    setSentryUserFromRequest(request);

    // The OAuth provider is built for `${origin}/mcp` and refuses a plain
    // http resource outside loopback, so send plain http to https first.
    if (url.protocol === "http:" && !isLoopbackUri(url.href)) {
      const target = new URL(url);
      target.protocol = "https:";
      return Response.redirect(target.toString(), 308);
    }

    // Every span, log, and metric of the request carries the client family,
    // and on `/mcp` how it authenticates, including rate-limited and
    // rejected requests.
    const clientFamily = resolveClientFamily(request.headers.get("user-agent"));
    setRequestTelemetry({
      "app.client.family": clientFamily,
      ...(classifyTrackedRoute(url.pathname)?.group === "mcp" && {
        [ACCESS_METHOD_ATTRIBUTE]: resolveAccessMethod(
          request.headers.get("Authorization"),
        ),
      }),
    });

    // --- Phase 1: Intercept preflight before the library can respond ---
    // Public metadata gets restrictive CORS; everything else gets a bare 204
    // with no CORS headers so the browser blocks the cross-origin request.
    if (request.method === "OPTIONS") {
      if (isPublicMetadataEndpoint(url.pathname)) {
        return await finalizeResponse(
          request,
          url,
          new Response(null, { status: 204 }),
        );
      }
      return await finalizeResponse(
        request,
        url,
        new Response(null, { status: 204 }),
      );
    }

    // RFC 9728: we expose only path-specific metadata for `/mcp...`.
    //
    // workers-oauth-provider intercepts every PRM well-known path itself, but
    // it is built per request for one resource and would also serve
    // origin-level metadata at `/.well-known/oauth-protected-resource`. Keep
    // our handler in front so every `/mcp...` URL has metadata and the origin
    // endpoint remains 404.
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      return await finalizeResponse(
        request,
        url,
        new Response("Not Found", { status: 404 }),
      );
    }

    if (
      url.pathname === "/.well-known/oauth-protected-resource/mcp" ||
      url.pathname.startsWith("/.well-known/oauth-protected-resource/mcp/")
    ) {
      return await finalizeResponse(
        request,
        url,
        createProtectedResourceMetadataResponse(url),
      );
    }

    // --- Rate limiting (before any OAuth/MCP processing) ---
    if (url.pathname.startsWith("/mcp") || url.pathname.startsWith("/oauth")) {
      const clientIP = getClientIp(request);

      if (clientIP) {
        const rateLimitResult = await checkRateLimit(
          clientIP,
          env.MCP_IP_RATE_LIMITER ?? env.MCP_RATE_LIMITER,
          {
            keyPrefix: "mcp:ip",
            errorMessage: MCP_RATE_LIMIT_EXCEEDED_MESSAGE,
          },
        );

        if (!rateLimitResult.allowed) {
          return await finalizeResponse(
            request,
            url,
            new Response(rateLimitResult.errorMessage, { status: 429 }),
            {
              responseReason: "local_rate_limit",
              rateLimitScope: "ip",
            },
          );
        }
      }
    }

    const activeSpan = Sentry.getActiveSpan();
    // Set utm_source early on /mcp requests so the attribute is present even
    // if the request is rejected before reaching mcp-handler.ts. Prefer the
    // attribution header so clients can avoid folding tags into the OAuth
    // resource URL; fall back to ?utm_source= for existing configs.
    if (url.pathname.startsWith("/mcp")) {
      const utmSource = resolveUtmSourceFromRequest(request, url);
      if (utmSource) {
        activeSpan?.setAttribute(UTM_SOURCE_ATTRIBUTE, utmSource);
      }
    }

    if (url.pathname.startsWith("/mcp")) {
      const sentryBearerAuth = parseSentryBearerAuthorization(
        request.headers.get("Authorization"),
      );

      if (sentryBearerAuth.matched) {
        if (!sentryBearerAuth.token) {
          return await finalizeResponse(
            request,
            url,
            new Response("Missing or invalid Sentry-Bearer token", {
              status: 401,
              headers: {
                "WWW-Authenticate":
                  'Sentry-Bearer realm="Sentry MCP", error="invalid_token", error_description="Missing or invalid Sentry-Bearer token"',
              },
            }),
          );
        }

        const response = await handleSentryBearerMcpRequest(
          request,
          env,
          ctx,
          sentryBearerAuth.token,
        );
        return await finalizeResponse(request, url, response);
      }
    }

    // Reject registrations with userinfo-spoofed redirect URIs before the
    // library stores the client (e.g. host@example.io).
    if (request.method === "POST" && url.pathname === "/oauth/register") {
      let hasUserInfoRedirect = false;
      try {
        const body = await request.clone().json<{
          redirect_uris?: unknown;
        }>();
        const redirectUris = Array.isArray(body.redirect_uris)
          ? body.redirect_uris
          : [];
        hasUserInfoRedirect = redirectUris.some(
          (uri) => typeof uri === "string" && redirectUriHasUserInfo(uri),
        );
      } catch {
        // Malformed body — let the library produce its own error.
      }
      if (hasUserInfoRedirect) {
        return await finalizeResponse(
          request,
          url,
          new Response(
            JSON.stringify({
              error: "invalid_redirect_uri",
              error_description:
                "redirect_uris must not contain a userinfo component",
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          ),
        );
      }
    }

    // --- Phase 2: Let the OAuth library handle the request ---
    // We normalize any CORS headers it returns in the response handling below.
    // Token requests name the resource in the form body; hand the provider
    // its one resource (see `getProviderResource`). Authorization requests
    // are rewritten in the authorize route, which needs the original.
    const isTokenRequest = url.pathname === "/oauth/token";
    const requestedResource = isTokenRequest
      ? await readTokenRequestResource(request)
      : undefined;
    const providerRequest = isTokenRequest
      ? await withProviderResource(request)
      : request;
    // Set, to the provider's deferred error log, when it refuses a grant or
    // access token that 0.x stored for another form of the MCP URL; the
    // request is replayed once after the stored resource is moved (see
    // `rebindLegacyResource`).
    const legacyResource: { refused?: () => void } = {};
    const oAuthProvider = new OAuthProvider({
      apiRoute: "/mcp",
      apiHandler: sentryMcpHandler,
      defaultHandler: app,
      // must match the routes registered in `app.ts`
      authorizeEndpoint: "/oauth/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      // RFC 8707 / RFC 9728: the one protected resource every grant and
      // token is bound to; it covers every `/mcp/...` path. Path-specific
      // metadata is served in phase 1.
      resourceMetadata: {
        resource: getProviderResource(url.origin),
        authorization_servers: [url.origin],
        bearer_methods_supported: ["header"],
      },
      // Accept HTTPS URL client_ids via Client ID Metadata Documents (CIMD).
      // Requires wrangler `global_fetch_strictly_public` (already set) so the
      // provider can safely fetch metadata without zone-origin SSRF bypass.
      // Root AS metadata advertises support automatically; scoped metadata is
      // handled in authorization-server-metadata.ts. The fallback keeps each
      // client's last good document for 24 hours, so a brief outage of the
      // host that serves it does not block authorization or refresh. Codex's
      // host refuses Worker fetches outright, so its document is pinned in
      // `clientIdMetadataDocuments`, provided by our workers-oauth-provider
      // patch.
      clientIdMetadataDocumentEnabled: true,
      clientIdMetadataDocumentFallback: true,
      clientIdMetadataDocuments: CLIENT_ID_METADATA_DOCUMENTS,
      // Native clients such as Cursor register RFC 8252 private-use scheme
      // redirect URIs (`cursor://...`). 0.x accepted them; keep doing so.
      allowPrivateUseRedirectUris: true,
      tokenExchangeCallback: (options) =>
        tokenExchangeCallback(options, env, request, clientFamily, {
          requestedResource,
        }),
      scopesSupported: Object.keys(SCOPES),
      // Expire grants after 30 days to prevent unbounded KV accumulation.
      // Sentry access tokens also have a 30-day lifetime, so re-auth is
      // required after this window regardless.
      refreshTokenTTL: 30 * 24 * 60 * 60,
      onError: ({ status, code, description, internal }) => {
        const log = () =>
          logWarn(`OAuth error response: ${status} ${code} - ${description}`, {
            loggerScope: ["cloudflare", "oauth", "provider"],
            extra: {
              "http.response.status_code": status,
              [OAUTH_ERROR_ATTRIBUTE]: bucketOAuthErrorCode(code),
              [OAUTH_ERROR_REASON_ATTRIBUTE]:
                bucketOAuthErrorDescription(description),
              // 1.x's stable slug for the failed check, such as
              // `grant_audience_unbound` for a grant stored for another
              // resource.
              [OAUTH_ERROR_INTERNAL_CATEGORY_ATTRIBUTE]: toScrubberSafeSlug(
                internal.category,
              ),
              [OAUTH_ERROR_INTERNAL_REASON_ATTRIBUTE]: toScrubberSafeSlug(
                internal.reason,
              ),
              "app.client.family": clientFamily,
            },
          });
        if (LEGACY_RESOURCE_REASONS.has(internal.reason)) {
          // Logged only if the replay below doesn't recover the request.
          legacyResource.refused = log;
          return;
        }
        log();
      },
    });

    const replayable =
      isTokenRequest ||
      (url.pathname.startsWith("/mcp") && request.headers.has("Authorization"))
        ? providerRequest.clone()
        : undefined;
    let response = await oAuthProvider.fetch(providerRequest, env, ctx);
    const logLegacyRefusal = legacyResource.refused;
    if (logLegacyRefusal) {
      const refused = response;
      if (replayable) {
        response = await replayAfterLegacyRebind(
          replayable,
          response,
          oAuthProvider,
          env,
          ctx,
          clientFamily,
        );
      }
      if (response === refused) {
        logLegacyRefusal();
      } else if (legacyResource.refused !== logLegacyRefusal) {
        // The replay was refused for a legacy reason too.
        legacyResource.refused?.();
      }
    }

    if (
      request.method === "POST" &&
      url.pathname === "/oauth/register" &&
      response.ok
    ) {
      // /oauth/register is the DCR path; CIMD clients never hit this endpoint.
      const registrationMethodTelemetry = {
        [CLIENT_REGISTRATION_METHOD_ATTRIBUTE]: "dcr" as const,
      };
      activeSpan?.setAttribute(
        CLIENT_REGISTRATION_METHOD_ATTRIBUTE,
        registrationMethodTelemetry[CLIENT_REGISTRATION_METHOD_ATTRIBUTE],
      );
      Sentry.metrics.count("app.oauth.register", 1, {
        attributes: {
          "app.client.family": clientFamily,
          ...registrationMethodTelemetry,
        },
      });
    }

    // --- Phase 3: Patch headers/metadata, then apply our CORS policy ---
    const patchedAuth = patchWwwAuthenticate(response, url);
    const patched = await patchRootAuthorizationServerMetadata(
      patchedAuth,
      url,
    );
    return await finalizeResponse(request, url, patched);
  },
};

export default Sentry.withSentry(
  getSentryConfig,
  wrappedOAuthProvider,
) satisfies ExportedHandler<Env>;
