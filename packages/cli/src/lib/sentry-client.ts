/**
 * Sentry API Client Configuration
 *
 * Provides request configuration for @sentry/api SDK functions,
 * including authentication, retry logic, timeout, and multi-region support.
 *
 * Authentication and routing configuration remain per request. The SDK client
 * and its parsing hooks are configured separately in sentry-sdk-client.ts.
 */

import type { SentryClient } from "@sentry/api";
import { getTraceData } from "@sentry/node";
import {
  computeInvalidationPrefixes,
  createApiTransport,
  type CredentialRequest,
  extractUrlPath,
  getValidatedResponseSource,
  parseRetryDelayMs,
  type ResponseBodyMode,
  type TransportCache,
} from "@sentry/api/client";
import type { RetryPolicy } from "@sentry/http";
import { sentryRetry } from "@sentry/toolkit-core/sentry-retry";
import { sentry } from "./app-identity.js";
import { formatAuthHeader } from "./auth-header.js";
import { seedCompletions } from "./api/completion-seed.js";
import {
  maybeWarnClaimlessCiToken,
  maybeWarnEnvTokenIgnored,
} from "./auth-hint.js";
import {
  DEFAULT_SENTRY_URL,
  getConfiguredSentryUrl,
  getUserAgent,
} from "./constants.js";
import {
  buildTlsErrorDetail,
  getCustomTlsOptions,
  isTlsCertError,
  warnIfSaasWithEnvCa,
} from "./custom-ca.js";
import { applyCustomHeaders } from "./custom-headers.js";
import {
  type CredentialContext,
  getCredentialContext,
  getRemainingLifetimeRatio,
  REFRESH_THRESHOLD,
  refreshToken,
  selectAccountForOrg,
} from "./db/auth.js";
import {
  ApiError,
  CliError,
  HostScopeError,
  MalformedAuthTokenError,
  RateLimitError,
  TimeoutError,
} from "./errors.js";
import { extractInputUrl } from "./fetch-input.js";
import type { Http1Dispatcher, NodeRequestInit } from "./http1-dispatcher.js";
import { isIdempotentOperation } from "./idempotent-operations.js";
import {
  isLocalServerRequest,
  LOCAL_IDENTITY,
  localCredentialFor,
} from "./local-server.js";
import { logger } from "./logger.js";
import { isSentrySaasUrl } from "./sentry-urls.js";
import {
  clearLastCacheHitAge,
  invalidateCachedResponsesMatching,
  lookupCachedResponse,
  storeCachedResponse,
} from "./response-cache.js";
import { scopeRequest } from "./target-scope.js";
import {
  isManualHttpTracing,
  keepInTransaction,
  withTracingSpan,
} from "./telemetry.js";
import {
  assertCredentialScope,
  isRequestOriginTrustedForContext,
  isRequestOriginTrustedForCustomHeadersInContext,
} from "./token-host.js";

const log = logger.withTag("http");

/** Default request timeout in milliseconds */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Per-endpoint timeout overrides, matched against the request URL's
 * pathname (first match wins, otherwise {@link REQUEST_TIMEOUT_MS}).
 */
type TimeoutOverride = {
  pattern: RegExp;
  timeoutMs: number;
};

const ENDPOINT_TIMEOUT_OVERRIDES: TimeoutOverride[] = [
  // Seer autofix POSTs trigger server-side root-cause analysis /
  // solution planning and can take up to ~2 minutes (see CLI-1D6).
  { pattern: /\/autofix\/?(?:\?|$)/, timeoutMs: 120_000 },
];

/**
 * Caps for automatic retries. Which statuses and methods retry is Sentry's
 * rule in `@sentry/toolkit-core/sentry-retry`.
 *
 * `maxDelayMs` caps the jittered backoff and the server-requested wait
 * (`Retry-After`, rate-limit reset); a longer server-requested wait is not
 * retried, so it surfaces instead of hanging. Sentry's API rate-limit windows
 * are usually one second, so honored waits are typically short. The per-wait
 * cap binds first; the total only bounds the worst case.
 */
const RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 1000,
  maxDelayMs: 10_000,
  maxTotalDelayMs: 30_000,
};

/** Header to mark requests as retries, preventing infinite token refresh loops */
const RETRY_MARKER_HEADER = "x-sentry-cli-retry";

const sdkResponseBodyModes = new WeakMap<Request, ResponseBodyMode>();

/**
 * Preserve the SDK's parsing intent before it calls fetch(Request), which
 * otherwise loses parseAs. Register once on each SDK client using this transport.
 */
export function registerSdkResponseBodyMode(
  client: SentryClient["client"],
): void {
  client.interceptors.request.use((request, options) => {
    const parseAs = options.parseAs;
    sdkResponseBodyModes.set(
      request,
      parseAs === "auto" || parseAs === "stream" ? parseAs : "buffer",
    );
    return request;
  });
}

/** Provenance attached only after manually validated discovery requests. */
export function getResponseRequestOrigin(
  response: Response,
): string | undefined {
  return getValidatedResponseSource(response)?.origin;
}

export function getResponseCredentialIdentity(
  response: Response,
): string | undefined {
  return getValidatedResponseSource(response)?.identity;
}

/**
 * Reject requests whose host the credential is not scoped to, then add the
 * CLI's headers. The transport sets Authorization afterwards.
 *
 * Only sets User-Agent, tracing, and custom headers. User-Agent is set per
 * request because it reads `SENTRY_PIPELINE` from the invocation's env, and
 * library-mode invocations share one transport. Content-Type is intentionally NOT set
 * here — callers are responsible for setting it based on their needs:
 * - SDK functions set their own Content-Type
 * - apiRequestToRegion always sends JSON and sets it explicitly
 * - rawApiRequest may or may not want Content-Type (e.g., string bodies)
 */
function prepareHeaders(
  headers: Headers,
  {
    input,
    credential,
  }: { input: Request | string | URL; credential: CredentialContext },
): void {
  // Host-scoping guard (defense in depth). Primary rejection happens at the
  // URL-arg / rc-shim entry points; this catches any code path that mutated
  // SENTRY_HOST/SENTRY_URL without going through those guards.
  assertCredentialScope(input, credential);

  if (!headers.has("User-Agent")) {
    headers.set("User-Agent", getUserAgent());
  }

  if (isManualHttpTracing()) {
    const traceData = getTraceData();
    if (traceData["sentry-trace"]) {
      headers.set("sentry-trace", traceData["sentry-trace"]);
    }
    if (traceData.baggage) {
      headers.set("baggage", traceData.baggage);
    }
  }

  // Inject user-configured custom headers for self-hosted proxies (IAP,
  // mTLS, etc.) — scoped to the request URL. Sentry Local never gets them:
  // any process can listen on its loopback port.
  applyCustomHeaders(
    headers,
    input,
    credential.source !== "local" &&
      isRequestOriginTrustedForCustomHeadersInContext(input, credential),
  );
}

/** Refresh ahead of expiry, once the token has used most of its lifetime. */
async function prepareCredential(
  credential: CredentialContext,
): Promise<CredentialContext> {
  const shouldRefresh = Boolean(
    credential.refreshable &&
    credential.expiresAt &&
    getRemainingLifetimeRatio(
      credential.expiresAt,
      credential.issuedAt,
      Date.now(),
    ) <= REFRESH_THRESHOLD,
  );
  if (!shouldRefresh) {
    return credential;
  }
  const refreshed = await refreshToken({ expectedCredential: credential });
  return Object.freeze({ ...credential, token: refreshed.token });
}

/**
 * Refresh the token after a 401.
 * @returns the refreshed credential, or undefined to return the 401
 */
async function refreshAfterUnauthorized(
  credential: CredentialContext,
): Promise<CredentialContext | undefined> {
  // Sentry Local has nothing to refresh, and a refresh must never swap a
  // stored token in for its dummy one.
  if (credential.source === "local") {
    return;
  }
  // refreshToken handles the token selection: it refreshes OAuth when OAuth is
  // the effective auth source, or returns the env token without refresh when
  // SENTRY_FORCE_ENV_TOKEN is set. If the token can't be refreshed (env token,
  // no refresh token), `refreshed` is false and the 401 propagates.
  try {
    const result = await refreshToken({
      force: true,
      expectedCredential: credential,
    });
    return result.refreshed
      ? Object.freeze({ ...credential, token: result.token })
      : undefined;
  } catch (error) {
    // Invalid refreshed credentials must propagate as an auth error, rather
    // than being swallowed by the best-effort refresh catch.
    if (error instanceof MalformedAuthTokenError) {
      throw error;
    }
    log.debug("Token refresh failed after 401", error);
    return;
  }
}

/** Resolve the per-request timeout for a URL via {@link ENDPOINT_TIMEOUT_OVERRIDES}. */
function resolveTimeoutMs(fullUrl: string): number {
  const pathname = extractUrlPath(fullUrl);
  for (const entry of ENDPOINT_TIMEOUT_OVERRIDES) {
    if (entry.pattern.test(pathname)) {
      return entry.timeoutMs;
    }
  }
  return REQUEST_TIMEOUT_MS;
}

/** Next steps for a request that got no response in time. */
function buildTimeoutHint(idempotent: boolean): string {
  const baseUrl = getApiBaseUrl();
  const retry = idempotent
    ? "Try again."
    : "The change may still have been applied; check before trying again.";
  const check = isSentrySaasUrl(baseUrl)
    ? `Check Sentry's status with: ${sentry`status`}`
    : `Check the server's health with: ${sentry`status --url ${baseUrl}`}`;
  return `The Sentry API at ${baseUrl} did not respond in time. ${retry}\n  ${check}`;
}

/**
 * Pass custom TLS options (CA certs for corporate proxies) and the caller's
 * undici dispatcher, if any, to each fetch.
 */
async function fetchWithCustomTls(
  input: Request | string | URL,
  init: RequestInit | undefined,
  dispatcher: Http1Dispatcher | undefined,
): Promise<Response> {
  // On Bun, this passes `tls: { ca }` to fetch(); on Node, the extra
  // property is harmless (Node honors NODE_EXTRA_CA_CERTS natively).
  const customTls = getCustomTlsOptions();
  if (customTls) {
    warnIfSaasWithEnvCa(extractInputUrl(input));
  }
  const requestInit: NodeRequestInit = {
    ...init,
    ...customTls,
    ...(dispatcher && { dispatcher }),
  };
  return await fetch(input, requestInit);
}

/** Best-effort `detail` from a Sentry error body. */
async function readErrorDetail(
  response: Response,
): Promise<string | undefined> {
  try {
    const parsed = JSON.parse(await response.text()) as { detail?: unknown };
    return typeof parsed.detail === "string" ? parsed.detail : undefined;
  } catch (error) {
    log.debug("Failed to read rate-limit response detail", error);
    return;
  }
}

/** The response cache, keyed by the CLI's identity fingerprint. */
const responseCache: TransportCache = {
  // Sentry Local's data changes with every envelope, so it is never cached.
  lookup: async ({ url, requestHeaders, identity }) =>
    identity === LOCAL_IDENTITY
      ? undefined
      : await lookupCachedResponse("GET", url, requestHeaders, identity),
  store: async ({ url, requestHeaders, identity }, response) => {
    if (identity !== LOCAL_IDENTITY) {
      await keepInTransaction(
        storeCachedResponse("GET", url, requestHeaders, response, identity),
      );
    }
  },
  /** Prefix computation: {@link computeInvalidationPrefixes}. */
  invalidate: async (url, identity) => {
    const prefixes = computeInvalidationPrefixes(url, getApiBaseUrl());
    await Promise.all(
      prefixes.map((prefix) =>
        invalidateCachedResponsesMatching(prefix, identity),
      ),
    );
  },
};

/**
 * Whether a failed attempt may be sent again: a timeout (the transport's
 * `ApiTimeoutError`, mapped to {@link TimeoutError} only after the last
 * attempt), or a network or body error. CLI errors, such as a TLS failure, a
 * host-scope rejection, or an auth error, will not change on a retry.
 */
function isRetryableError(error: unknown): boolean {
  return !(error instanceof CliError);
}

/** Wrap a request in an `http.client` span when the CLI traces HTTP by hand. */
async function withHttpSpan(
  { method, path }: { method: string; path: string },
  run: () => Promise<Response>,
): Promise<Response> {
  if (!isManualHttpTracing()) {
    return await run();
  }
  return await withTracingSpan(
    `${method} ${path}`,
    "http.client",
    async (span) => {
      const response = await run();
      span.setAttribute("http.response.status_code", response.status);
      if (!response.ok) {
        span.setStatus({ code: 2, message: `${response.status}` });
      }
      return response;
    },
    { "http.request.method": method, "url.path": path },
  );
}

/** Sentry org slugs are never entirely numeric, so digits are an org id. */
const NUMERIC_ORG_ID = /^\d+$/;

/**
 * Use the stored account that knows the organization the request's path
 * targets (`selectAccountForOrg`), so requests built without an org's
 * region still reach it. Only accounts on the request's server qualify: its
 * URL is already built. Requests routed by `resolveOrgBaseUrl` picked an
 * account, on any server, before their URL was built.
 */
function selectAccountForRequest({ url, scope }: CredentialRequest): void {
  if (!scope) {
    return;
  }
  const { organization } = scope;
  selectAccountForOrg(
    organization,
    NUMERIC_ORG_ID.test(organization) ? organization : undefined,
    { server: url },
  );
}

/**
 * The CLI's transport options: stored credentials, host-scope checks, the
 * response cache, and the CLI's error classes. Timeouts, the 401 refresh,
 * and redirect validation are in `@sentry/api/client`. The transport retries
 * each attempt through {@link sentryRetry}.
 */
function createCliTransport({
  credential,
  timeoutMs,
  dispatcher,
  retryLockConflict,
}: AuthenticatedFetchOptions) {
  return createApiTransport<CredentialContext>({
    credentials: {
      current: async (request) => {
        // Checked first: a request to Sentry Local carries only the dummy
        // token, whatever credential is pinned or stored.
        if (isLocalServerRequest(request.url)) {
          return localCredentialFor(request.url);
        }
        if (!credential) {
          selectAccountForRequest(request);
        }
        const current = credential ?? getCredentialContext();
        if (!current) {
          await refreshToken();
          throw new Error(
            "Authentication state was not available after refresh",
          );
        }
        maybeWarnClaimlessCiToken(current);
        return current;
      },
      prepare: prepareCredential,
      refresh: refreshAfterUnauthorized,
      authorization: (current) => formatAuthHeader(current.token),
    },
    retry: sentryRetry({
      policy: RETRY_POLICY,
      isRetryableError,
      retryLockConflict: retryLockConflict === true,
      onRetry: ({ attempt, delayMs }, { method, url }) =>
        log.debug(
          `${method} ${extractUrlPath(url)} → retry ${attempt + 1}/${RETRY_POLICY.maxRetries} after ${Math.round(delayMs)}ms`,
        ),
    }),
    timeoutMs: timeoutMs ?? resolveTimeoutMs,
    fetch: (input, init) => fetchWithCustomTls(input, init, dispatcher),
    prepareHeaders,
    isIdempotent: isIdempotentOperation,
    refreshedRequestHeader: RETRY_MARKER_HEADER,
    origins: {
      trusts: (url, current) => isRequestOriginTrustedForContext(url, current),
      reject: (destination, current) =>
        new HostScopeError("Redirect destination", destination, current.host),
    },
    errors: {
      timeout: ({ timeoutMs, idempotent }) =>
        new TimeoutError(
          `Request timed out after ${Math.round(timeoutMs / 1000)}s.`,
          buildTimeoutHint(idempotent),
        ),
      // TLS certificate errors are deterministic — don't retry
      fatal: (error) =>
        isTlsCertError(error)
          ? new ApiError(
              "TLS certificate error",
              0,
              buildTlsErrorDetail(error as Error),
            )
          : undefined,
    },
    cache: responseCache,
    logger: log,
    span: withHttpSpan,
  });
}

/**
 * Create a fetch function with authentication, timeout, retry, caching, and 401 refresh.
 *
 * This wraps the native fetch with `@sentry/api/client`:
 * - **Response caching** for GET requests (checked before hitting the network)
 * - Auth token injection (Bearer token)
 * - Request timeout via AbortController
 * - Automatic retry on transient HTTP errors (429, 500, 502-504), network errors,
 *   and timeouts — for GET/HEAD/OPTIONS, operations Sentry marks idempotent
 *   (see idempotent-operations.ts), or any method with `idempotent`
 * - 429 handling (any method; rejected before processing): waits for the
 *   server's rate-limit reset when it fits the cap, otherwise throws
 *   {@link RateLimitError}
 * - 401 handling: force-refreshes the token and retries once (any method)
 * - Jittered exponential backoff between retries
 * - User-Agent header for API analytics
 *
 * Cache is checked first — on a hit, auth refresh, timeout, and retry logic are
 * all skipped. On a miss or for non-GET methods, the full authenticated flow runs
 * and successful GET responses are stored in the cache afterward.
 *
 * @returns A fetch-compatible function for use with @sentry/api SDK functions
 */
type AuthenticatedFetchOptions = {
  credential?: CredentialContext | undefined;
  validatedRedirects?: boolean | undefined;
  /** Complete successful GET bodies inside the retry/timeout budget. */
  bufferResponseBody?: boolean;
  /**
   * Caller asserts that replaying the request is harmless, so transient
   * failures retry for any method. Operations Sentry marks idempotent retry
   * without this; set it for writes the server dedupes that the catalog
   * cannot match, such as chunk uploads to the server-provided URL.
   */
  idempotent?: boolean | undefined;
  /**
   * Also retry a 409, which the endpoint sends while another request holds
   * its lock, such as release commits during a parallel `set-commits`. Only
   * for endpoints whose 409 rejects the request before it changes anything.
   */
  retryLockConflict?: boolean | undefined;
  /**
   * Per-attempt timeout for every request through this fetch, replacing
   * {@link resolveTimeoutMs}. For callers whose URL comes from the server,
   * such as chunk uploads, so no path override can match it.
   */
  timeoutMs?: number;
  /** undici dispatcher for every request, such as one from `createHttp1Dispatcher`. */
  dispatcher?: Http1Dispatcher | undefined;
};

function createAuthenticatedFetch(
  options: AuthenticatedFetchOptions = {},
): (input: Request | string | URL, init?: RequestInit) => Promise<Response> {
  const transport = createCliTransport(options);
  const authenticatedFetch = async (
    input: Request | string | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    // Reset cache-hit age so it reflects only this request's outcome.
    // Commands read it after their primary API call to show cache-age hints.
    clearLastCacheHitAge();

    // Once-per-process hint when env-var auth token is shadowed by a
    // stored OAuth login. Runs here (rather than at command entry) so
    // the hint only fires for commands that actually exercise auth —
    // `sentry help` and similar local-only commands stay quiet.
    // Internally rate-limited and cheap on repeat calls.
    maybeWarnEnvTokenIgnored();

    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    const path = extractUrlPath(input);
    // Keyed by the SDK's Request, so read from `input` itself.
    const responseBody =
      method.toUpperCase() !== "GET"
        ? "stream"
        : ((input instanceof Request
            ? sdkResponseBodyModes.get(input)
            : undefined) ?? (options.bufferResponseBody ? "buffer" : "stream"));
    // A target-scoped invocation (`limitToTarget`) refuses a request
    // outside its scope here, for every caller. Its own lookups come back
    // through this fetch.
    const scoped = await scopeRequest(input, init, (lookup) =>
      scopedFetch(lookup),
    );
    if (scoped.response) {
      return scoped.response;
    }
    const response = await transport.request(scoped.input, init, {
      validateRedirects: options.validatedRedirects === true,
      idempotent: options.idempotent === true,
      responseBody,
    });
    if (response.status === 429) {
      throw new RateLimitError(
        path,
        parseRetryDelayMs(response.status, response.headers),
        await readErrorDetail(response),
      );
    }
    await scoped.verify(response);
    return response;
  };
  // Every API response, fresh or cached, seeds shell completion, so no API
  // function has to remember to. Awaited so a command that exits right
  // after its request still stores the entities.
  const scopedFetch = async (
    input: Request | string | URL,
    init?: RequestInit,
  ): Promise<Response> =>
    await seedCompletions(
      extractInputUrl(input),
      await authenticatedFetch(input, init),
    );
  return scopedFetch;
}

/** Singleton authenticated fetch instance - reused across all requests */
let cachedFetch: typeof fetch | null = null;

/**
 * Get the shared authenticated fetch instance.
 * Cast to `typeof fetch` for compatibility with @sentry/api SDK options.
 */
function getAuthenticatedFetch(
  options: AuthenticatedFetchOptions = {},
): typeof fetch {
  if (
    options.credential ||
    options.validatedRedirects ||
    options.bufferResponseBody ||
    options.idempotent ||
    options.retryLockConflict ||
    options.timeoutMs !== undefined ||
    options.dispatcher
  ) {
    return createAuthenticatedFetch(options);
  }
  if (!cachedFetch) {
    cachedFetch = createAuthenticatedFetch(options);
  }
  return cachedFetch;
}

/**
 * Get the Sentry API base URL.
 * Supports self-hosted instances via SENTRY_URL env var.
 */
export function getApiBaseUrl(credential = getCredentialContext()): string {
  return getConfiguredSentryUrl() ?? credential?.host ?? DEFAULT_SENTRY_URL;
}

/**
 * Get the control silo URL.
 * This is always sentry.io for SaaS, or the custom URL for self-hosted.
 *
 * Read lazily (not at module load) so that SENTRY_URL set after import
 * (e.g., from URL argument parsing for self-hosted instances) is respected.
 */
export function getControlSiloUrl(credential = getCredentialContext()): string {
  return getApiBaseUrl(credential);
}

/**
 * Get authenticated transport configuration for direct fetch callers.
 *
 * Generated SDK operations use getSdkClientConfig from sentry-sdk-client.ts
 * so their parsing intent reaches the transport. Bound SDK clients register
 * registerSdkResponseBodyMode on their own underlying client.
 *
 * Returns the common transport options:
 * - `baseUrl`: The API base URL for the target region
 * - `fetch`: Authenticated fetch with retry, timeout, and 401 refresh
 * - `throwOnError`: Always false (we handle errors ourselves)
 *
 * @param regionUrl - The base URL for the target region (e.g., https://us.sentry.io)
 * @returns Configuration for direct fetch calls or bound SDK client setup
 */
export function getSdkConfig(
  regionUrl: string,
  options: AuthenticatedFetchOptions = {},
) {
  const normalizedBase = regionUrl.endsWith("/")
    ? regionUrl.slice(0, -1)
    : regionUrl;

  return {
    // The SDK adds the API base path to its operation paths, so baseUrl
    // is the plain region URL.
    baseUrl: normalizedBase,
    fetch: getAuthenticatedFetch(options),
    throwOnError: false as const,
  };
}

/**
 * Get SDK config for the default API (control silo or self-hosted).
 *
 * The credential is not pinned, so the transport can still pick the stored
 * account that knows the organization a request's path names; it only picks
 * among accounts on the server this base URL belongs to.
 */
export function getDefaultSdkConfig(
  options: Pick<AuthenticatedFetchOptions, "bufferResponseBody"> = {},
) {
  return getSdkConfig(getApiBaseUrl(), options);
}

/**
 * Get SDK config for the control silo.
 * Used for endpoints that are always on the control silo (OAuth, user accounts, regions).
 */
export function getControlSdkConfig() {
  const credential = getCredentialContext();
  return getSdkConfig(getControlSiloUrl(credential), { credential });
}

/**
 * Reset the cached fetch instance.
 * Useful for testing or when auth state changes.
 */
export function resetAuthenticatedFetch(): void {
  cachedFetch = null;
}

/** @internal Test-only — see {@link ENDPOINT_TIMEOUT_OVERRIDES}. */
export function __resolveRequestTimeoutMsForTests(fullUrl: string): number {
  return resolveTimeoutMs(fullUrl);
}

/**
 * @internal Test-only — temporarily prepend a timeout override. The returned
 * disposer restores the original list.
 */
export function __injectTimeoutOverrideForTests(
  override: TimeoutOverride,
): () => void {
  ENDPOINT_TIMEOUT_OVERRIDES.unshift(override);
  return () => {
    const idx = ENDPOINT_TIMEOUT_OVERRIDES.indexOf(override);
    if (idx >= 0) {
      ENDPOINT_TIMEOUT_OVERRIDES.splice(idx, 1);
    }
  };
}
