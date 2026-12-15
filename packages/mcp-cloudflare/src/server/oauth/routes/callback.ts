import type { ClientInfo } from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { logIssue, logWarn } from "@sentry/mcp-core/telem/logging";
import { Hono } from "hono";
import {
  getRememberedSkillsForClient,
  renderApprovalDialog,
} from "../../lib/approval-dialog";
import { resolveClientFamilyFromName } from "../../lib/client-family";
import { isRegisteredRedirectUri } from "../../lib/redirect-uri";
import type { Env } from "../../types";
import type { AuthRequestWithSkills } from "../complete";
import { SENTRY_TOKEN_URL } from "../constants";
import {
  createAuthorizationErrorRedirect,
  createOAuthFailureResponse,
  exchangeCodeForAccessToken,
  getAuthorizationServerIssuer,
  getClientAuthorizationError,
  getOAuthCallbackFailureDetails,
  validateResourceParameter,
} from "../helpers";
import { parseResourceMcpConstraints } from "../resource-scope";
import { type OAuthState, verifyAndParseState } from "../state";
import {
  CLIENT_REGISTRATION_METHOD_ATTRIBUTE,
  getClientRegistrationMethodTelemetry,
} from "../telemetry";

/**
 * OAuth Callback Endpoint (GET /oauth/callback)
 *
 * This route handles the callback from Sentry after the user signs in. It
 * exchanges the temporary code for a Sentry token, then renders the consent
 * screen with the signed-in account. The token stays sealed in the consent
 * form until the user approves (POST /oauth/authorize) or switches accounts.
 */
// Export Hono app for /callback endpoint
export default new Hono<{ Bindings: Env }>().get("/", async (c) => {
  // Verify and parse the signed state
  let parsedState: OAuthState;
  try {
    const rawState = c.req.query("state") ?? "";
    parsedState = await verifyAndParseState(rawState, c.env.COOKIE_SECRET);
  } catch (err) {
    logWarn("Invalid state received on OAuth callback", {
      loggerScope: ["cloudflare", "oauth", "callback"],
      extra: { error: String(err) },
    });
    return c.text("Invalid state", 400);
  }

  // Reconstruct oauth request info exactly as provided by downstream client
  const oauthReqInfo = parsedState.req as unknown as AuthRequestWithSkills;

  if (!oauthReqInfo.clientId) {
    logWarn("Missing clientId in OAuth state", {
      loggerScope: ["cloudflare", "oauth", "callback"],
    });
    return c.text("Invalid state", 400);
  }

  // Validate redirectUri is a valid URL
  if (!oauthReqInfo.redirectUri) {
    logWarn("Missing redirectUri in OAuth state", {
      loggerScope: ["cloudflare", "oauth", "callback"],
    });
    return c.text("Authorization failed: No redirect URL provided", 400);
  }

  try {
    // oxlint-disable-next-line no-new -- the worker types lack URL.canParse, so parse to validate
    new URL(oauthReqInfo.redirectUri);
  } catch (err) {
    logWarn(`Invalid redirectUri in OAuth state: ${oauthReqInfo.redirectUri}`, {
      loggerScope: ["cloudflare", "oauth", "callback"],
      extra: { error: String(err) },
    });
    return c.text("Authorization failed: Invalid redirect URL", 400);
  }

  // Validate resource parameter per RFC 8707
  const resourceFromState = oauthReqInfo.resource;
  if (
    resourceFromState !== undefined &&
    !validateResourceParameter(resourceFromState, c.req.url)
  ) {
    logWarn("Invalid resource parameter in callback", {
      loggerScope: ["cloudflare", "oauth", "callback"],
      extra: {
        resource: resourceFromState,
        clientId: oauthReqInfo.clientId,
      },
    });

    return c.text("Authorization failed: Invalid resource parameter", 400);
  }

  // Validate redirectUri is registered for this client
  let client: ClientInfo | null;
  try {
    client = await c.env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId);
    const uriIsAllowed = isRegisteredRedirectUri(
      oauthReqInfo.redirectUri,
      client?.redirectUris,
    );
    if (!uriIsAllowed) {
      logWarn("Redirect URI not registered for client on callback", {
        loggerScope: ["cloudflare", "oauth", "callback"],
        extra: {
          clientId: oauthReqInfo.clientId,
          redirectUri: oauthReqInfo.redirectUri,
          registeredUris: client?.redirectUris,
          clientName: client?.clientName,
        },
      });
      return c.text("Authorization failed: Invalid redirect URL", 400);
    }
  } catch (lookupErr) {
    const eventId = logIssue(
      "Failed to validate client redirect URI on callback",
      {
        contexts: {
          oauth: {
            clientId: oauthReqInfo.clientId,
            redirectUri: oauthReqInfo.redirectUri,
          },
        },
        extra: { error: String(lookupErr) },
        loggerScope: ["cloudflare", "oauth", "callback"],
      },
    );
    return createOAuthFailureResponse({
      message:
        "There was an internal error validating the callback redirect URL.",
      status: 500,
      eventId,
    });
  }

  const oauthError = c.req.query("error") ?? undefined;
  if (oauthError) {
    const failure = getOAuthCallbackFailureDetails({ oauthError });
    const logMessage = "[oauth] Upstream authorization callback error";
    const logOptions = {
      contexts: {
        oauth: {
          clientId: oauthReqInfo.clientId,
          oauthError,
          errorDescription: c.req.query("error_description"),
        },
      },
      extra: {
        queryKeys: [...new URL(c.req.url).searchParams.keys()],
      },
      loggerScope: ["cloudflare", "oauth", "callback"],
    } as const;
    if (failure.shouldLogIssue) {
      logIssue(logMessage, logOptions);
    } else {
      logWarn(logMessage, logOptions);
    }

    // State and the redirect URI are both validated above,
    // so relay the error to the client per RFC 6749 §4.1.2.1 with its
    // original state instead of rendering a page the client never sees.
    const clientError = getClientAuthorizationError(oauthError);
    return createAuthorizationErrorRedirect(
      oauthReqInfo.redirectUri,
      clientError.code,
      clientError.description,
      oauthReqInfo.state,
      getAuthorizationServerIssuer(c.req.url),
    );
  }

  if (!c.req.query("code")) {
    logWarn("[oauth] Callback reached without code or upstream error", {
      contexts: {
        oauth: {
          clientId: oauthReqInfo.clientId,
        },
      },
      extra: {
        queryKeys: [...new URL(c.req.url).searchParams.keys()],
      },
      loggerScope: ["cloudflare", "oauth", "callback"],
    });

    return createOAuthFailureResponse({
      message:
        "The authorization callback did not include an authorization code.",
      status: 400,
    });
  }

  // Exchange the code for an access token
  // Note: redirect_uri must match the one used in the authorization request
  // This is the Sentry callback URL, not the downstream MCP client's redirect URI
  const sentryCallbackUrl = new URL("/oauth/callback", c.req.url).href;
  const [payload, errResponse] = await exchangeCodeForAccessToken({
    upstream_url: new URL(
      SENTRY_TOKEN_URL,
      `https://${c.env.SENTRY_HOST || "sentry.io"}`,
    ).href,
    client_id: c.env.SENTRY_CLIENT_ID,
    client_secret: c.env.SENTRY_CLIENT_SECRET,
    code: c.req.query("code"),
    redirect_uri: sentryCallbackUrl,
  });
  if (errResponse) return errResponse;

  const defaultSkills = await getRememberedSkillsForClient(
    c.req.header("Cookie") ?? null,
    oauthReqInfo.clientId,
    c.env.COOKIE_SECRET,
  );
  const response = await renderApprovalDialog({
    client,
    account: payload.user,
    server: {
      name: "Sentry MCP",
    },
    scope: parseResourceMcpConstraints(oauthReqInfo.resource),
    redirectUri: oauthReqInfo.redirectUri,
    state: {
      oauthReqInfo,
      upstream: payload,
    },
    cookieSecret: c.env.COOKIE_SECRET,
    defaultSkills,
  });
  // The page carries a sealed upstream token; keep it out of every cache.
  response.headers.set("Cache-Control", "no-store");

  const registrationMethodTelemetry = getClientRegistrationMethodTelemetry(
    oauthReqInfo.clientId,
  );
  Sentry.getActiveSpan()?.setAttribute(
    CLIENT_REGISTRATION_METHOD_ATTRIBUTE,
    registrationMethodTelemetry[CLIENT_REGISTRATION_METHOD_ATTRIBUTE],
  );
  Sentry.metrics.count("app.oauth.consent_prompted", 1, {
    attributes: {
      "app.client.family": resolveClientFamilyFromName(client?.clientName),
      ...registrationMethodTelemetry,
    },
  });

  return response;
});
