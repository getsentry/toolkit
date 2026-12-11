/**
 * Env-Token Host Snapshot
 *
 * Captures the host an env-var auth token (`SENTRY_AUTH_TOKEN` /
 * `SENTRY_TOKEN`) is scoped to, BEFORE any post-boot code path can mutate
 * `env.SENTRY_HOST`/`env.SENTRY_URL` (specifically before
 * `applySentryCliRcEnvShim` writes from a `.sentryclirc` file).
 *
 * Trust model for the snapshot source:
 *
 * - `SENTRY_HOST`/`SENTRY_URL` from env are NOT unconditionally trusted.
 *   In layered CI environments (e.g. GitHub Actions `$GITHUB_ENV`), a
 *   low-privilege step can write env vars that a later high-privilege step
 *   inherits — without having read access to `SENTRY_AUTH_TOKEN`. So
 *   env-host and env-token may have different integrity levels.
 *
 * - For `sntrys_` org-auth tokens, the embedded `url` claim is the
 *   authoritative source: the real Sentry server wrote it at issuance
 *   time, and it can't be overridden by env injection. The claim wins
 *   over env when both are present.
 *
 * - For non-`sntrys_` tokens (no claim), env is the only signal
 *   available. The layered-CI risk is accepted on purpose; see "CLI Host
 *   Trust" in `docs/operations/security.md`. The recommendation is to use
 *   `sntrys_` tokens in CI.
 *
 * - `.sentryclirc` files are never read here — they have weaker integrity
 *   than either env or token claims. A `sntrys_` token that the rc shim
 *   injects is scoped to its own claim through
 *   {@link scopeRcTokenToClaim}, never to anything else in the file (see
 *   `assertRcUrlTrusted` in `sentryclirc.ts` for the attack this blocks).
 *
 * Boot ordering (see `src/cli.ts::preloadProjectContext`):
 *   1. captureEnvTokenHost()      ← this module, env + claim, synchronous
 *   2. findProjectRoot            ← populates .sentryclirc cache
 *   3. applySentryCliRcEnvShim    ← may write env.SENTRY_URL
 *   4. getDefaultUrl() fallback   ← may write env.SENTRY_URL
 */

import { isSaaSTrustOrigin } from "@sentry/toolkit-core/sentry-origin";
import { DEFAULT_SENTRY_URL, normalizeUrl } from "./constants.js";
import { getRawEnvToken } from "./db/auth.js";
import { getEnv, withEnv } from "./env.js";
import { ConfigError } from "./errors.js";
import { parseSntrysClaim } from "./token-claims.js";

type HostSnapshot = {
  host: string;
  /** Whether `host` came from the token's `sntrys_` claim. */
  hostFromClaim: boolean;
  configuredHost: string | null;
  claimError?: ConfigError;
  /**
   * The env token present when the snapshot was taken. A token set later
   * (the `.sentryclirc` shim copies `[auth] token` into `SENTRY_AUTH_TOKEN`)
   * was not scoped by this snapshot, except through `rcClaim`.
   */
  token?: string;
  /** A `.sentryclirc` `sntrys_` token and its claim host. */
  rcClaim?: { token: string; host: string };
};
const EXPLICIT_SCHEME_RE = /^([a-z][a-z\d+.-]*):\/\//i;

function normalizeHost(
  input: string | undefined,
  source: string,
): string | undefined {
  if (!input) {
    return;
  }
  const scheme = input.trim().match(EXPLICIT_SCHEME_RE)?.[1]?.toLowerCase();
  try {
    if (scheme && scheme !== "http" && scheme !== "https") {
      throw new TypeError("Unsupported URL scheme");
    }
    const parsed = new URL(normalizeUrl(input) as string);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    ) {
      throw new TypeError("Invalid URL");
    }
    return parsed.origin;
  } catch {
    throw new ConfigError(`${source} must be a credential-free HTTP(S) URL.`);
  }
}

function captureClaimHost(token: string | undefined): {
  host?: string | undefined;
  error?: ConfigError;
} {
  if (!token?.startsWith("sntrys_")) {
    return {};
  }
  const claim = parseSntrysClaim(token);
  if (!claim) {
    // Opaque tokens, including legacy sntrys_ strings without a usable claim,
    // still use the configured URL or SaaS. No claimed host was trusted.
    return {};
  }
  try {
    return { host: normalizeHost(claim.url, "The active token URL claim") };
  } catch (error) {
    if (error instanceof ConfigError) {
      return { error };
    }
    throw error;
  }
}

const snapshotState = {
  byEnv: new WeakMap<NodeJS.ProcessEnv, HostSnapshot>(),
};

/**
 * Snapshot the env-token's scoping host. Idempotent — second and subsequent
 * calls are no-ops.
 *
 * Resolution order:
 * 1. `sntrys_` token claim's `url` — authoritative for org-auth tokens.
 *    Immune to env injection because the claim is embedded in the token
 *    bytes (which the attacker can't read in layered-CI attacks).
 * 2. `SENTRY_HOST`/`SENTRY_URL` from env — fallback for non-`sntrys_`
 *    tokens that don't carry a claim.
 * 3. `DEFAULT_SENTRY_URL` (SaaS).
 */
export function captureEnvTokenHost(): void {
  const env = getEnv();
  if (snapshotState.byEnv.has(env)) {
    return;
  }
  const configuredHost =
    normalizeHost(
      env["SENTRY_HOST"]?.trim() || env["SENTRY_URL"]?.trim(),
      env["SENTRY_HOST"]?.trim() ? "SENTRY_HOST" : "SENTRY_URL",
    ) ?? null;
  snapshotState.byEnv.set(env, snapshotEnvToken(configuredHost));
}

/** Scope the current env token to its claim, else `configuredHost`, else SaaS. */
function snapshotEnvToken(configuredHost: string | null): HostSnapshot {
  const token = getRawEnvToken();
  // Claim first: for sntrys_ tokens, the embedded url is authoritative.
  const claim = captureClaimHost(token);
  return {
    configuredHost,
    host: claim.host ?? configuredHost ?? DEFAULT_SENTRY_URL,
    hostFromClaim: claim.host !== undefined,
    ...(claim.error ? { claimError: claim.error } : {}),
    ...(token ? { token } : {}),
  };
}

/**
 * Return the pinned env-token host, auto-capturing on first call. The
 * standard boot path calls `captureEnvTokenHost()` explicitly; this
 * auto-capture covers library-mode callers that bypass the boot.
 */
export function getEnvTokenHost(): string {
  const env = getEnv();
  if (!snapshotState.byEnv.has(env)) {
    captureEnvTokenHost();
  }
  const snapshot = snapshotState.byEnv.get(env);
  if (snapshot?.claimError) {
    throw snapshot.claimError;
  }
  return (
    getRcClaimHost(snapshot, getRawEnvToken()) ??
    snapshot?.host ??
    DEFAULT_SENTRY_URL
  );
}

function getRcClaimHost(
  snapshot: HostSnapshot | undefined,
  token: string | undefined,
): string | undefined {
  return token !== undefined && snapshot?.rcClaim?.token === token
    ? snapshot.rcClaim.host
    : undefined;
}

/**
 * Scope the env token that the `.sentryclirc` shim just injected to its
 * `sntrys_` claim, so {@link getEnvTokenHost} returns the claim's host for
 * it. No-op for a token without a usable claim (it keeps the boot host),
 * and before the boot snapshot exists: a snapshot taken after the shim
 * would not know the token came from rc.
 */
export function scopeRcTokenToClaim(): void {
  const env = getEnv();
  const snapshot = snapshotState.byEnv.get(env);
  const token = getRawEnvToken();
  if (!(snapshot && token) || snapshot.token === token) {
    return;
  }
  const { host } = captureClaimHost(token);
  if (host) {
    snapshotState.byEnv.set(env, { ...snapshot, rcClaim: { token, host } });
  }
}

/**
 * The host the active `.sentryclirc` token had before its claim scoped it:
 * the boot `SENTRY_HOST`/`SENTRY_URL`, else SaaS. `undefined` unless
 * `token` is the claim-scoped rc token. `SENTRY_CUSTOM_HEADERS` use it, so
 * a host that only the rc file names never receives them.
 */
export function getRcTokenBootHost(token: string): string | undefined {
  const snapshot = snapshotState.byEnv.get(getEnv());
  return getRcClaimHost(snapshot, token) ? snapshot?.host : undefined;
}

/**
 * The env token's host when it is known from a trusted source: the token's
 * `sntrys_` claim, or a Sentry SaaS origin (the default when no server is
 * configured). Gates using the env token as an account of its own, next to
 * stored logins (see `getEnvAccount` in `db/auth.ts`).
 *
 * A self-hosted `SENTRY_HOST`/`SENTRY_URL` alone is not enough: in layered
 * CI it can be injected without access to the token (see the trust model
 * above), and treating it as the token's server would send the token there
 * even when a stored login exists. Such tokens keep the stored-login-first
 * behavior; `SENTRY_FORCE_ENV_TOKEN` opts into them explicitly.
 *
 * `undefined` as well when the current env token was not present at the
 * snapshot (a `.sentryclirc` token, whose server is unknown) or its claim
 * is malformed.
 */
export function getTrustedEnvTokenHost(): string | undefined {
  const env = getEnv();
  if (!snapshotState.byEnv.has(env)) {
    captureEnvTokenHost();
  }
  const snapshot = snapshotState.byEnv.get(env);
  const token = getRawEnvToken();
  if (!(snapshot && token) || snapshot.claimError || snapshot.token !== token) {
    return;
  }
  if (!(snapshot.hostFromClaim || isSaaSTrustOrigin(snapshot.host))) {
    return;
  }
  return snapshot.host;
}

/**
 * Scope the env token in `derived`, a copy of the current environment, as if
 * it had been set at startup: to its `sntrys_` claim, else the
 * `SENTRY_HOST`/`SENTRY_URL` this environment had at boot, else SaaS. By now
 * the copy's `SENTRY_HOST`/`SENTRY_URL` can come from a `.sentryclirc` or the
 * persisted default, which must not scope the token. The copy may carry a
 * different token than the boot environment did (`sentry mcp`'s deprecated
 * `--access-token`), so the token is read from the copy.
 */
export function scopeEnvTokenToBootHost(derived: NodeJS.ProcessEnv): void {
  const configuredHost = getBootConfiguredSentryUrl() ?? null;
  snapshotState.byEnv.set(
    derived,
    withEnv(derived, () => snapshotEnvToken(configuredHost)),
  );
}

/**
 * Give `derived`, a copy of the current environment, the env-token host this
 * environment snapshotted instead of one re-read from the copy, so the copy
 * scopes its env token the same way.
 */
export function inheritEnvTokenHost(derived: NodeJS.ProcessEnv): void {
  const env = getEnv();
  if (!snapshotState.byEnv.has(env)) {
    captureEnvTokenHost();
  }
  const snapshot = snapshotState.byEnv.get(env);
  if (snapshot) {
    snapshotState.byEnv.set(derived, snapshot);
  }
}

/** Only the explicit URL captured at boot may migrate a legacy stored login. */
export function getBootConfiguredSentryUrl(): string | undefined {
  const env = getEnv();
  if (!snapshotState.byEnv.has(env)) {
    captureEnvTokenHost();
  }
  return snapshotState.byEnv.get(env)?.configuredHost ?? undefined;
}

/** @internal */
export function resetEnvTokenHostForTesting(): void {
  snapshotState.byEnv = new WeakMap<NodeJS.ProcessEnv, HostSnapshot>();
}
