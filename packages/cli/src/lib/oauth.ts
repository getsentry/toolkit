/**
 * OAuth Authentication
 *
 * Implements RFC 8628 Device Authorization Grant for Sentry OAuth.
 * https://datatracker.ietf.org/doc/html/rfc8628
 */

import {
  deviceCodeRequestBody,
  deviceTokenRequestBody,
} from "@sentry/toolkit-core/oauth-device";
import { advanceDevicePoll } from "@sentry/toolkit-core/oauth-poll";
import { safeParse } from "valibot";
import type { DeviceCodeResponse, TokenResponse } from "../types/index.js";
import {
  DeviceCodeResponseSchema,
  TokenErrorResponseSchema,
  TokenResponseSchema,
} from "../types/index.js";
import { SENTRY_SCOPES } from "./api-scope.js";
import { DEFAULT_SENTRY_URL, getConfiguredSentryUrl } from "./constants.js";
import {
  buildTlsErrorDetail,
  getCustomTlsOptions,
  isTlsCertError,
  warnIfSaasWithEnvCa,
} from "./custom-ca.js";
import { applyCustomHeaders } from "./custom-headers.js";
import { setAuthToken } from "./db/auth.js";
import { getEnv } from "./env.js";
import {
  ApiError,
  AuthError,
  DeviceFlowError,
  HostScopeError,
  ValidationError,
} from "./errors.js";
import { logger } from "./logger.js";
import { normalizeHttpOrigin } from "./sentry-urls.js";
import { getActiveTokenHost, isLoginTrustAnchorFor } from "./token-host.js";
import { getLoginCommand, sentry } from "./app-identity.js";

/**
 * Get the Sentry instance URL for OAuth endpoints.
 *
 * Read lazily (not at module load) so that SENTRY_URL set after import
 * (e.g., from URL argument parsing for self-hosted instances) is respected
 * by the device flow and token refresh.
 */
function getSentryUrl(): string {
  return getConfiguredSentryUrl() ?? DEFAULT_SENTRY_URL;
}

/**
 * Public OAuth client ID for sentry.io.
 *
 * Device Authorization Grant (RFC 8628) is a public-client flow — no client
 * secret is involved, so this value is safe to commit. It is equivalent to the
 * `SENTRY_CLIENT_ID` repo variable used by CI.
 *
 * Self-hosted instances must override this via the `SENTRY_CLIENT_ID` env var
 * or the `SENTRY_CLIENT_ID_BUILD` build-time define.
 */
const DEFAULT_OAUTH_CLIENT_ID =
  "1d673b81d60ef84c951359c36296972ca6fd41bd8f45acd2d3a783a3b3c28e41";

/**
 * OAuth client ID
 *
 * Priority: SENTRY_CLIENT_ID env var → SENTRY_CLIENT_ID_BUILD (build-time) → committed default
 *
 * Read at call time (not module load time) so tests can override SENTRY_CLIENT_ID
 * after module initialization.
 *
 * @see script/build.ts
 */
declare const SENTRY_CLIENT_ID_BUILD: string | undefined;
export function getClientId(): string {
  return (
    getEnv()["SENTRY_CLIENT_ID"] ??
    (typeof SENTRY_CLIENT_ID_BUILD !== "undefined"
      ? SENTRY_CLIENT_ID_BUILD
      : DEFAULT_OAUTH_CLIENT_ID)
  );
}

/** OAuth scopes requested by the CLI. Exported for doc generation. */
export const OAUTH_SCOPES: readonly string[] = [
  "project:read",
  "project:write",
  "project:admin",
  "project:releases",
  "org:read",
  "org:integrations",
  "event:read",
  "event:write",
  "member:read",
  "team:read",
  "team:write",
  "team:admin",
  "alerts:read",
  "alerts:write",
];

/**
 * Opt-in scopes the default login also requests for token commands and saved
 * Explore queries. They stay out of {@link OAUTH_SCOPES}, so a
 * login without them isn't stale and isn't re-authorized on upgrade. Servers
 * that don't know one (older self-hosted) reject the whole device-flow
 * request, so {@link requestDeviceCode} drops it and asks again.
 */
const OAUTH_OPTIONAL_SCOPES: ReadonlySet<string> = new Set([
  "org:tokens",
  "org:ci",
  "saved_query:read",
  "saved_query:write",
]);

/** Space-joined scope string for OAuth requests (full default set). */
const SCOPES = [...OAUTH_SCOPES, ...OAUTH_OPTIONAL_SCOPES].join(" ");

/**
 * The command that logs in again with the default scopes plus `scopes`.
 * `auth refresh --scope` grants exactly the scopes it lists, so naming
 * `scopes` alone would take the rest of the login's access away.
 */
export function loginWithScopesCommand(scopes: readonly string[]): string {
  return sentry`auth refresh --scope ${[...OAUTH_SCOPES, ...scopes].join(",")}`;
}

const UNKNOWN_SCOPE_RE = /^Unknown scope: (\S+)$/;

/**
 * The opt-in scope a device-code error rejects as unknown, if any.
 *
 * @param errorText - Body of the failed device-code response
 */
function unknownOptionalScope(errorText: string): string | undefined {
  let body: unknown;
  try {
    body = JSON.parse(errorText);
  } catch (error) {
    logger.debug("Non-JSON error from device code endpoint", error);
    return;
  }
  const parsed = safeParse(TokenErrorResponseSchema, body);
  if (!parsed.success || parsed.output.error !== "invalid_scope") {
    return;
  }
  const scope = UNKNOWN_SCOPE_RE.exec(
    parsed.output.error_description ?? "",
  )?.[1];
  return scope && OAUTH_OPTIONAL_SCOPES.has(scope) ? scope : undefined;
}

/**
 * Read-only subset of {@link OAUTH_SCOPES}.
 *
 * Derived by keeping only scopes whose action is `:read`. This assumes every
 * read-granting scope the CLI requests carries the `:read` suffix — true for
 * the current list. `org:integrations` grants install/uninstall, so excluding
 * it here is intended. If a future read-ish scope without that suffix is
 * added to `OAUTH_SCOPES`, update this filter explicitly.
 */
const OAUTH_SCOPES_READ_ONLY: readonly string[] = OAUTH_SCOPES.filter((scope) =>
  scope.endsWith(":read"),
);

/** Scopes this CLI knows; `--scope` warns about any other. */
const KNOWN_SCOPE_SET = new Set<string>(SENTRY_SCOPES);

/**
 * Options for {@link resolveOAuthScopeString}. At most one of `readOnly` /
 * `scopes` should be set by callers; the command layer enforces mutual
 * exclusivity before calling this.
 */
export type OAuthScopeSelection = {
  /** Request only the read-only subset of {@link OAUTH_SCOPES}. */
  readOnly?: boolean;
  /** Explicit list of scopes to request. Unknown ones get a warning. */
  scopes?: readonly string[];
};

/**
 * Resolve the space-joined OAuth scope string for a device-flow request.
 *
 * Precedence: explicit `scopes` → `readOnly` subset → full default
 * ({@link SCOPES}). Explicit scopes are normalized to lowercase; duplicates
 * are collapsed while preserving first-seen order. A scope missing from
 * {@link SENTRY_SCOPES} gets a warning but is still requested: Sentry is the
 * authority, and a newer server can know scopes this CLI release doesn't.
 *
 * @throws {ValidationError} when `scopes` is empty after normalization.
 */
export function resolveOAuthScopeString(
  selection: OAuthScopeSelection = {},
): string {
  if (selection.scopes !== undefined) {
    return normalizeExplicitScopes(selection.scopes);
  }
  if (selection.readOnly) {
    return OAUTH_SCOPES_READ_ONLY.join(" ");
  }
  return SCOPES;
}

/**
 * Lowercase and de-duplicate an explicit scope list into a space-joined
 * string. Order of first appearance is preserved.
 */
function normalizeExplicitScopes(scopes: readonly string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of scopes) {
    const scope = raw.trim().toLowerCase();
    if (!scope) {
      continue;
    }
    if (seen.has(scope)) {
      continue;
    }
    if (!KNOWN_SCOPE_SET.has(scope)) {
      logger.warn(`Unknown scope "${scope}"`);
    }
    seen.add(scope);
    out.push(scope);
  }
  if (out.length === 0) {
    throw new ValidationError("No scopes provided to --scope", "scope");
  }
  return out.join(" ");
}

type DeviceFlowCallbacks = {
  onUserCode: (
    userCode: string,
    verificationUri: string,
    verificationUriComplete: string,
  ) => void | Promise<void>;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wrap a fetch call with connection error handling.
 * Converts network errors into user-friendly ApiError messages.
 */
export async function fetchWithConnectionError(
  url: string,
  init: RequestInit,
  customHeadersTrusted?: boolean,
): Promise<Response> {
  // Inject custom headers for self-hosted proxies (IAP, mTLS, etc.) —
  // URL-scoped so they don't leak to untrusted hosts.
  const merged = new Headers(init.headers);
  applyCustomHeaders(merged, url, customHeadersTrusted);
  const effectiveInit: RequestInit = { ...init, headers: merged };

  try {
    const customTls = getCustomTlsOptions();
    if (customTls) {
      warnIfSaasWithEnvCa(url);
    }

    return await fetch(url, { ...effectiveInit, ...customTls });
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    const targetOrigin = new URL(url).origin;

    // TLS certificate errors — give actionable guidance
    if (isTlsCertError(error)) {
      throw new ApiError(
        `TLS certificate error connecting to ${targetOrigin}`,
        0,
        buildTlsErrorDetail(error),
      );
    }

    const isConnectionError =
      error.message.includes("ECONNREFUSED") ||
      error.message.includes("fetch failed") ||
      error.message.includes("network");

    if (isConnectionError) {
      throw new ApiError(
        `Cannot connect to Sentry at ${targetOrigin}`,
        0,
        "Check your network connection and SENTRY_URL configuration",
      );
    }
    throw error;
  }
}

/**
 * Refuse to POST a refresh token to a host that doesn't match the active
 * token's scope. Defense-in-depth for the rare case where SENTRY_HOST/URL
 * was mutated without going through the URL-arg / rc-shim guards.
 */
function assertRefreshHostTrusted(refreshUrl: string): string {
  const origin = normalizeHttpOrigin(refreshUrl);
  if (!origin) {
    throw new HostScopeError(
      "OAuth refresh token",
      "<unknown host>",
      getActiveTokenHost(),
    );
  }
  return origin;
}

/**
 * Request a device code from Sentry's device authorization endpoint.
 *
 * @param scope - Space-joined scope string to request. Omit it for the default
 *   login: the full {@link SCOPES} set, minus any opt-in scope the server
 *   doesn't know. An explicit string is requested as is, even when it equals
 *   the defaults, because its caller needs every scope in it.
 * @param loginHint - Email of the account expected to approve the request
 */
async function requestDeviceCode(
  scope: string | undefined,
  loginHint?: string,
): Promise<DeviceCodeResponse> {
  return await requestDeviceCodeFor(scope ?? SCOPES, loginHint, !scope);
}

async function requestDeviceCodeFor(
  scope: string,
  loginHint: string | undefined,
  dropUnknownOptional: boolean,
): Promise<DeviceCodeResponse> {
  const clientId = getClientId();
  const host = getSentryUrl();
  const response = await fetchWithConnectionError(
    `${host}/oauth/device/code/`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "error",
      body: deviceCodeRequestBody(clientId, scope, loginHint),
    },
    isLoginTrustAnchorFor(host) || undefined,
  );

  if (!response.ok) {
    const errorText = await response.text();
    const requested = scope.split(" ");
    const unknown = dropUnknownOptional
      ? unknownOptionalScope(errorText)
      : undefined;
    if (unknown && requested.includes(unknown)) {
      logger.debug(
        `Sentry doesn't know the ${unknown} scope; requesting the login without it`,
      );
      return await requestDeviceCodeFor(
        requested.filter((s) => s !== unknown).join(" "),
        loginHint,
        true,
      );
    }
    throw new ApiError(
      "Failed to initiate device flow",
      response.status,
      errorText,
      "/oauth/device/code/",
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch (parseError) {
    logger.debug("Non-JSON response from device code endpoint", parseError);
    throw new ApiError(
      "Invalid response from device authorization endpoint",
      response.status,
      "The server returned a non-JSON response body.",
      "/oauth/device/code/",
    );
  }

  const result = safeParse(DeviceCodeResponseSchema, data);
  if (!result.success) {
    throw new ApiError(
      "Invalid response from device authorization endpoint",
      response.status,
      result.issues.map((i) => i.message).join(", "),
      "/oauth/device/code/",
    );
  }

  return result.output;
}

/**
 * Poll Sentry's token endpoint for the access token
 */
async function pollForToken(deviceCode: string): Promise<TokenResponse> {
  const host = getSentryUrl();
  const response = await fetchWithConnectionError(
    `${host}/oauth/token/`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "error",
      body: deviceTokenRequestBody(getClientId(), deviceCode),
    },
    isLoginTrustAnchorFor(host) || undefined,
  );

  let data: unknown;
  try {
    data = await response.json();
  } catch (parseError) {
    logger.debug("Non-JSON response from token endpoint", parseError);
    throw new ApiError(
      "Unexpected response from token endpoint",
      response.status,
      "The server returned a non-JSON response body (possible proxy or CDN issue).",
      "/oauth/token/",
    );
  }

  // Try to parse as success response first
  const tokenResult = safeParse(TokenResponseSchema, data);
  if (tokenResult.success) {
    return tokenResult.output;
  }

  // Try to parse as error response
  const errorResult = safeParse(TokenErrorResponseSchema, data);
  if (errorResult.success) {
    throw new DeviceFlowError(
      errorResult.output.error,
      errorResult.output.error_description,
    );
  }

  // If neither schema matches, throw a generic error
  throw new ApiError(
    "Unexpected response from token endpoint",
    response.status,
    JSON.stringify(data),
    "/oauth/token/",
  );
}

type PollResult =
  | { status: "success"; token: TokenResponse }
  | { status: "retry"; intervalSeconds: number }
  | { status: "error"; message: string };

/**
 * Handle a single poll attempt, returning a result object
 */
async function attemptPoll(
  deviceCode: string,
  intervalSeconds: number,
): Promise<PollResult> {
  try {
    const token = await pollForToken(deviceCode);
    return { status: "success", token };
  } catch (error) {
    if (!(error instanceof DeviceFlowError)) {
      throw error;
    }

    const outcome = advanceDevicePoll(intervalSeconds, error.code);
    switch (outcome.status) {
      case "retry":
        return outcome;
      case "expired":
        return {
          status: "error",
          message: `Device code expired. Please run '${getLoginCommand()}' again.`,
        };
      case "denied":
        return {
          status: "error",
          message: `You denied the authorization request. Y tho? Run '${getLoginCommand()}' if you change your mind.`,
        };
      case "unexpected":
        return { status: "error", message: error.message };
    }
  }
}

/**
 * Perform the Device Flow for OAuth authentication (RFC 8628).
 *
 * Initiates the device authorization flow by requesting a device code,
 * then polls for the access token until the user completes authorization.
 *
 * @param callbacks - Callbacks for UI updates during the flow
 * @param timeout - Maximum time to wait for authorization in ms (default: 10 minutes)
 * @param scope - Space-joined scope string to request. Omit it for the default
 *   login (see {@link requestDeviceCode}). Build it via
 *   {@link resolveOAuthScopeString}.
 * @param loginHint - Email of the account expected to approve the request.
 *   Sentry refuses approval from any other signed-in user.
 * @returns The token response containing access_token and metadata
 * @throws {ApiError} When unable to connect to Sentry or API returns an error
 * @throws {DeviceFlowError} When authorization fails, is denied, or times out
 */
export async function performDeviceFlow(
  callbacks: DeviceFlowCallbacks,
  timeout = 600_000, // 10 minutes default (matches Sentry's expires_in)
  scope?: string,
  loginHint?: string,
): Promise<TokenResponse> {
  // Step 1: Request device code
  const {
    device_code,
    user_code,
    verification_uri,
    verification_uri_complete,
    interval,
    expires_in,
  } = await requestDeviceCode(scope, loginHint);

  // Notify caller of the user code
  await callbacks.onUserCode(
    user_code,
    verification_uri,
    verification_uri_complete ?? `${verification_uri}?user_code=${user_code}`,
  );

  // Calculate absolute timeout
  const timeoutAt = Date.now() + Math.min(timeout, expires_in * 1000);

  // Track polling interval (may increase on slow_down)
  let pollInterval = interval;

  // Step 2: Poll for token
  while (Date.now() < timeoutAt) {
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await sleep(pollInterval * 1000);

    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    const result = await attemptPoll(device_code, pollInterval);

    switch (result.status) {
      case "success":
        return result.token;
      case "retry":
        pollInterval = result.intervalSeconds;
        continue;
      case "error":
        throw new DeviceFlowError("authorization_failed", result.message);
      default:
        throw new DeviceFlowError("unexpected_error", "Unexpected poll result");
    }
  }

  throw new DeviceFlowError(
    "expired_token",
    "Authentication timed out. Please try again.",
  );
}

/** Where {@link completeOAuthFlow} / {@link setApiToken} store the token. */
export type StoreTokenOptions = {
  /**
   * Store the token as a new, active account, keeping earlier logins for
   * `sentry auth switch` (a re-login as the same user on the same server is
   * folded back into one account once user info is recorded). When false
   * (the default), the active account's credentials are replaced — what
   * re-authentication (`sentry auth login --force`, `sentry auth refresh`,
   * automatic login) expects.
   */
  newAccount?: boolean | undefined;
  /**
   * Re-authorize this stored account in place instead of the active one
   * (scope recovery for an account picked for the target org).
   */
  accountId?: string | undefined;
  /**
   * OAuth client ID that issued the token. Defaults to {@link getClientId}.
   */
  clientId?: string | undefined;
};

/**
 * Complete the OAuth flow by storing the token in the database. The token
 * is scoped to {@link getSentryUrl} so the fetch-layer trust check refuses
 * to attach it to other hosts.
 *
 * @param tokenResponse - The token response from performDeviceFlow
 * @param options - Whether to add a new account or replace the active one
 */
export async function completeOAuthFlow(
  tokenResponse: TokenResponse,
  options: StoreTokenOptions = {},
): Promise<void> {
  setAuthToken(
    tokenResponse.access_token,
    tokenResponse.expires_in,
    tokenResponse.refresh_token,
    {
      host: getSentryUrl(),
      clientId: options.clientId ?? getClientId(),
      newAccount: options.newAccount,
      accountId: options.accountId,
    },
  );
}

/**
 * Store an API token directly (alternative to OAuth device flow).
 *
 * Use this for users who have an existing API token from Sentry settings.
 *
 * @param token - The API token to store
 * @param options - Whether to add a new account or replace the active one
 */
export async function setApiToken(
  token: string,
  options: StoreTokenOptions = {},
): Promise<void> {
  setAuthToken(token, undefined, undefined, {
    host: getSentryUrl(),
    newAccount: options.newAccount,
  });
}

/** Refresh an access token using a refresh token. */
export async function refreshAccessToken(
  refreshToken: string,
  options: { credentialHost: string; clientId?: string | undefined },
): Promise<TokenResponse> {
  const clientId = options.clientId || getClientId();
  const credentialHost = assertRefreshHostTrusted(options.credentialHost);

  const response = await fetchWithConnectionError(
    `${credentialHost}/oauth/token/`,
    {
      method: "POST",
      // Never replay a refresh credential to a server-selected destination.
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    },
    true,
  );

  if (!response.ok) {
    let rejected = false;
    try {
      const errorResult = safeParse(
        TokenErrorResponseSchema,
        await response.json(),
      );
      rejected =
        errorResult.success && errorResult.output.error === "invalid_grant";
    } catch (error) {
      logger.debug("Failed to parse token refresh error response", error);
    }
    if (rejected) {
      throw new AuthError(
        "expired",
        `Session expired because the refresh credential was rejected. Run '${getLoginCommand()}' to re-authenticate.`,
      );
    }
    throw new ApiError(
      "Token refresh failed",
      response.status,
      "The refresh endpoint returned an unexpected failure.",
      "/oauth/token/",
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch (parseError) {
    logger.debug("Non-JSON response from token refresh endpoint", parseError);
    throw new ApiError(
      "Unexpected response from token refresh endpoint",
      response.status,
      "The server returned a non-JSON response body (possible proxy or CDN issue).",
      "/oauth/token/",
    );
  }

  const result = safeParse(TokenResponseSchema, data);

  if (!result.success) {
    throw new ApiError(
      "Invalid response from token refresh endpoint",
      response.status,
      result.issues.map((i) => i.message).join(", "),
      "/oauth/token/",
    );
  }

  return result.output;
}

/** Exchange a single-use setup credential without retries or redirects. */
export async function exchangeSetupCode(
  code: string,
  host: string,
  clientId: string = getClientId(),
): Promise<TokenResponse> {
  const response = await fetchWithConnectionError(
    host + "/oauth/token/",
    {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:sentry:params:oauth:grant-type:setup_code",
        client_id: clientId,
        setup_code: code,
      }),
    },
    isLoginTrustAnchorFor(host) || undefined,
  );

  if (!response.ok) {
    throw new AuthError(
      "invalid",
      "Setup-code authentication failed. Generate a new setup code in Sentry and try again.",
    );
  }

  let data: unknown;

  try {
    data = await response.json();
  } catch {
    throw new AuthError(
      "invalid",
      "The setup endpoint returned an invalid token response. Generate a new setup code in Sentry.",
    );
  }

  const result = safeParse(TokenResponseSchema, data);

  if (!result.success) {
    throw new AuthError(
      "invalid",
      "The setup endpoint returned an invalid token response. Generate a new setup code in Sentry.",
    );
  }

  return result.output;
}
