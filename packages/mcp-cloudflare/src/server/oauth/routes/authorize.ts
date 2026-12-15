import {
  AuthorizationError,
  type AuthRequest,
  CimdFetchError,
} from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { logWarn } from "@sentry/mcp-core/telem/logging";
import { type Context, Hono } from "hono";
import { SCOPES } from "../../../constants";
import { parseRedirectApproval } from "../../lib/approval-dialog";
import { resolveClientFamilyFromName } from "../../lib/client-family";
import { redirectUriHasUserInfo } from "../../lib/html-utils";
import { isRegisteredRedirectUri } from "../../lib/redirect-uri";
import type { Env } from "../../types";
import { classifyClientMetadataFailure } from "../client-metadata-failure";
import {
  type AuthRequestWithSkills,
  completeApprovedAuthorization,
} from "../complete";
import { SENTRY_AUTH_URL } from "../constants";
import {
  ACCESS_DENIED_DESCRIPTION,
  createAuthorizationErrorRedirect,
  createResourceValidationError,
  getAuthorizationServerIssuer,
  getUpstreamAuthorizeUrl,
  parseIdpHint,
  promptRequestsAccountSelection,
  validateResourceParameter,
} from "../helpers";
import { type OAuthState, signState } from "../state";
import {
  CLIENT_REGISTRATION_METHOD_ATTRIBUTE,
  getClientRegistrationMethodTelemetry,
} from "../telemetry";

// Long enough to sign in, sign up for Sentry, and approve consent on Sentry.
const UPSTREAM_STATE_TTL_MS = 30 * 60 * 1000;

/**
 * Sends the browser to sign in on Sentry. The callback renders the consent
 * screen once Sentry says who the user is.
 */
async function redirectToUpstream(
  env: Env,
  request: Request,
  oauthReqInfo: AuthRequestWithSkills,
  {
    forcePrompt = false,
    idpHint,
  }: { forcePrompt?: boolean; idpHint?: string | undefined } = {},
) {
  const now = Date.now();
  const payload: OAuthState = {
    req: oauthReqInfo as unknown as Record<string, unknown>,
    iat: now,
    exp: now + UPSTREAM_STATE_TTL_MS,
  };
  const signedState = await signState(payload, env.COOKIE_SECRET);

  const responseHeaders = new Headers();
  responseHeaders.set(
    "location",
    getUpstreamAuthorizeUrl({
      upstream_url: new URL(
        SENTRY_AUTH_URL,
        `https://${env.SENTRY_HOST || "sentry.io"}`,
      ).href,
      scope: Object.keys(SCOPES).join(" "),
      client_id: env.SENTRY_CLIENT_ID,
      redirect_uri: new URL("/oauth/callback", request.url).href,
      state: signedState,
      force_prompt: forcePrompt,
      idp_hint: idpHint,
    }),
  );

  return new Response(null, {
    status: 302,
    headers: responseHeaders,
  });
}

function getUrlHost(value: string): string | undefined {
  try {
    return new URL(value).host;
  } catch {
    return undefined;
  }
}

/**
 * Renders a failure to resolve a CIMD client's metadata document locally.
 * Without client metadata the redirect URI cannot be validated, so the error
 * is never relayed to the client (CIMD draft §6.1). Returns undefined for
 * unclassified failures so they keep reaching Sentry.
 */
function createClientMetadataFailureResponse(
  c: Context<{ Bindings: Env }>,
  error: unknown,
): Response | undefined {
  if (!(error instanceof CimdFetchError)) {
    return undefined;
  }
  const failure = classifyClientMetadataFailure(error);
  if (!failure) {
    return undefined;
  }

  logWarn("OAuth client metadata could not be resolved", {
    loggerScope: ["cloudflare", "oauth", "authorize"],
    extra: {
      clientIdHost: getUrlHost(error.metadataUrl),
      failureClass: failure.failureClass,
      failureReason: failure.reason,
      metadataStatus: failure.status,
    },
  });

  if (failure.failureClass === "transient") {
    return c.text(
      "Client metadata is temporarily unavailable. Try again later.",
      503,
    );
  }
  return c.text(
    "Invalid client_id: client metadata could not be retrieved or is invalid",
    400,
  );
}

// Export Hono app for /authorize endpoints
export default new Hono<{ Bindings: Env }>()
  /**
   * OAuth Authorization Endpoint (GET /oauth/authorize)
   *
   * This route initiates the OAuth flow when a user wants to log in.
   */
  .get("/", async (c) => {
    let oauthReqInfo: AuthRequest;
    try {
      oauthReqInfo = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
    } catch (err) {
      // workers-oauth-provider >= 0.10.0 throws AuthorizationError for
      // expected authorization-request validation failures (missing
      // client_id, invalid redirect URI, etc). These are user-correctable
      // and must be rendered locally when no redirectUri is attached, so
      // don't forward them to Sentry.
      if (err instanceof AuthorizationError) {
        const errorMessage = err.description;
        if (errorMessage.includes("Invalid redirect URI")) {
          // parseAuthRequest threw before producing a request, so read the
          // attempted values directly from the query string.
          const authUrl = new URL(c.req.url);
          const attemptedClientId = authUrl.searchParams.get("client_id");
          const attemptedRedirectUri = authUrl.searchParams.get("redirect_uri");
          let registeredUris: string[] | undefined;
          let clientName: string | undefined;
          if (attemptedClientId) {
            try {
              const client =
                await c.env.OAUTH_PROVIDER.lookupClient(attemptedClientId);
              registeredUris = client?.redirectUris;
              clientName = client?.clientName;
            } catch {}
          }
          logWarn(`OAuth authorization failed: ${errorMessage}`, {
            loggerScope: ["cloudflare", "oauth", "authorize"],
            extra: {
              error: errorMessage,
              clientId: attemptedClientId,
              redirectUri: attemptedRedirectUri,
              registeredUris,
              clientName,
            },
          });
          return c.text("Invalid redirect URI", 400);
        }

        logWarn(`OAuth authorization request rejected: ${errorMessage}`, {
          loggerScope: ["cloudflare", "oauth", "authorize"],
          extra: { code: err.code, error: errorMessage },
        });

        // Once redirect URI validation has succeeded, the provider attaches
        // the validated redirectUri so the error can be safely relayed to
        // the client instead of rendered locally.
        if (err.redirectUri) {
          return createAuthorizationErrorRedirect(
            err.redirectUri,
            err.code,
            errorMessage,
            err.state,
            err.issuer ?? getAuthorizationServerIssuer(c.req.url),
          );
        }

        return c.text(errorMessage, 400);
      }
      const clientMetadataFailure = createClientMetadataFailureResponse(c, err);
      if (clientMetadataFailure) {
        return clientMetadataFailure;
      }
      // Re-throw other errors to be captured by Sentry
      throw err;
    }

    const { clientId } = oauthReqInfo;
    if (!clientId) {
      return c.text("Invalid request", 400);
    }

    // Reject redirect URIs with userinfo components
    if (redirectUriHasUserInfo(oauthReqInfo.redirectUri)) {
      logWarn("Rejected redirect URI with userinfo component", {
        loggerScope: ["cloudflare", "oauth", "authorize"],
        extra: { clientId, redirectUri: oauthReqInfo.redirectUri },
      });
      return c.text("Invalid redirect URI", 400);
    }

    // Validate resource parameter per RFC 8707
    const requestUrl = new URL(c.req.url);
    const resourceParams = requestUrl.searchParams.getAll("resource");
    const resourceParam =
      resourceParams.length <= 1 ? (resourceParams[0] ?? null) : undefined;
    const hasInvalidResourceParam =
      resourceParams.length > 1 ||
      (resourceParam !== null &&
        !validateResourceParameter(resourceParam, c.req.url));

    if (hasInvalidResourceParam) {
      logWarn("Invalid resource parameter in authorization request", {
        loggerScope: ["cloudflare", "oauth", "authorize"],
        extra: {
          resource: resourceParams,
          requestUrl: c.req.url,
          clientId,
        },
      });

      // Use validated redirect_uri from oauthReqInfo (already validated by parseAuthRequest)
      // instead of raw query param to prevent open redirects
      if (oauthReqInfo.redirectUri) {
        return createResourceValidationError(
          oauthReqInfo.redirectUri,
          oauthReqInfo.state,
          c.req.url,
        );
      }

      return c.text("Invalid resource parameter", 400);
    }

    const { resource: _resource, ...oauthReqInfoWithoutResource } =
      oauthReqInfo as AuthRequestWithSkills;

    // Preserve resource in state (library's AuthRequest doesn't include it)
    const oauthReqInfoWithResource: AuthRequestWithSkills = {
      ...oauthReqInfoWithoutResource,
      ...(resourceParam ? { resource: resourceParam } : {}),
    };

    const idpHint = parseIdpHint(requestUrl.searchParams.getAll("idp_hint"));
    return await redirectToUpstream(
      c.env,
      c.req.raw,
      oauthReqInfoWithResource,
      {
        // Clients such as Copilot CLI send an OIDC `prompt` to add another
        // account, and a hinted sign-in always ends on Sentry's consent screen,
        // so the user sees which account and org they are connecting.
        forcePrompt:
          promptRequestsAccountSelection(
            requestUrl.searchParams.get("prompt"),
          ) || idpHint !== undefined,
        idpHint,
      },
    );
  })

  /**
   * Consent decision (POST /oauth/authorize)
   *
   * The callback renders the consent screen after Sentry sign-in. Approve
   * issues the MCP grant with the sealed upstream token. Deny redirects the
   * MCP client with `error=access_denied`. Switch account signs in on Sentry
   * again with its account prompt.
   */
  .post("/", async (c) => {
    let result: Awaited<ReturnType<typeof parseRedirectApproval>>;
    try {
      result = await parseRedirectApproval(c.req.raw, c.env.COOKIE_SECRET);
    } catch (err) {
      logWarn("Failed to parse approval form", {
        loggerScope: ["cloudflare", "oauth", "authorize"],
        extra: { error: String(err) },
      });
      return c.text("Invalid request", 400);
    }

    const { state, headers, skills, decision } = result;
    const oauthReqInfo = state.oauthReqInfo as unknown as AuthRequestWithSkills;

    // Reject redirect URIs with userinfo components
    if (redirectUriHasUserInfo(oauthReqInfo.redirectUri)) {
      logWarn("Rejected redirect URI with userinfo component", {
        loggerScope: ["cloudflare", "oauth", "authorize"],
        extra: {
          clientId: oauthReqInfo.clientId,
          redirectUri: oauthReqInfo.redirectUri,
        },
      });
      return c.text("Invalid redirect URI", 400);
    }

    // Validate redirectUri first to prevent open redirects from error responses
    let client = null;
    try {
      client = await c.env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId);
      const uriIsAllowed = isRegisteredRedirectUri(
        oauthReqInfo.redirectUri,
        client?.redirectUris,
      );
      if (!uriIsAllowed) {
        logWarn("Redirect URI not registered for client", {
          loggerScope: ["cloudflare", "oauth", "authorize"],
          extra: {
            clientId: oauthReqInfo.clientId,
            redirectUri: oauthReqInfo.redirectUri,
            registeredUris: client?.redirectUris,
            clientName: client?.clientName,
          },
        });
        return c.text("Invalid redirect URI", 400);
      }
    } catch (lookupErr) {
      logWarn("Failed to validate client redirect URI", {
        loggerScope: ["cloudflare", "oauth", "authorize"],
        extra: { error: String(lookupErr) },
      });
      return c.text("Invalid request", 400);
    }

    if (decision === "deny") {
      return createAuthorizationErrorRedirect(
        oauthReqInfo.redirectUri,
        "access_denied",
        ACCESS_DENIED_DESCRIPTION,
        oauthReqInfo.state,
        getAuthorizationServerIssuer(c.req.url),
      );
    }

    // Validate resource parameter (RFC 8707)
    const resourceFromState = oauthReqInfo.resource;
    if (
      resourceFromState !== undefined &&
      !validateResourceParameter(resourceFromState, c.req.url)
    ) {
      logWarn("Invalid resource parameter in authorization approval", {
        loggerScope: ["cloudflare", "oauth", "authorize"],
        extra: {
          resource: resourceFromState,
          clientId: oauthReqInfo.clientId,
        },
      });

      return createResourceValidationError(
        oauthReqInfo.redirectUri,
        oauthReqInfo.state,
        c.req.url,
      );
    }

    const registrationMethodTelemetry = getClientRegistrationMethodTelemetry(
      oauthReqInfo.clientId,
    );
    Sentry.getActiveSpan()?.setAttribute(
      CLIENT_REGISTRATION_METHOD_ATTRIBUTE,
      registrationMethodTelemetry[CLIENT_REGISTRATION_METHOD_ATTRIBUTE],
    );
    const clientFamily = resolveClientFamilyFromName(client?.clientName);

    if (decision === "switch_account") {
      Sentry.metrics.count("app.oauth.account_switched", 1, {
        attributes: {
          "app.client.family": clientFamily,
          ...registrationMethodTelemetry,
        },
      });
      return await redirectToUpstream(c.env, c.req.raw, oauthReqInfo, {
        forcePrompt: true,
      });
    }

    Sentry.metrics.count("app.oauth.consent_granted", 1, {
      attributes: {
        "app.client.family": clientFamily,
        ...registrationMethodTelemetry,
      },
    });

    return await completeApprovedAuthorization({
      env: c.env,
      request: c.req.raw,
      oauthReqInfo: { ...oauthReqInfo, skills },
      upstream: state.upstream,
      clientName: client?.clientName,
      headers,
    });
  });
