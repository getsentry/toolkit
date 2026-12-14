/**
 * Extract Sentry scope identifiers from a 403 response, so we can hint
 * at the specific missing scope instead of a hardcoded default
 * (getsentry/cli#785 #9).
 *
 * Sentry's standard 403 path is a DRF `PermissionDenied` with no
 * structured scope info, but some endpoints include the scope in the
 * free-text `detail`. We also peek at a few plausible structured field
 * names (`required` / `requiredScopes` / `scopes`) in case they're
 * added later. Empty result → callers fall back to their defaults.
 */

import { SENTRY_SCOPES as API_SCOPES, type SentryScope } from "@sentry/api";

const OIDC_SCOPES = new Set<SentryScope>(["openid", "profile", "email"]);

/**
 * Sentry's token scopes from `@sentry/api`, sorted, without the OIDC scopes
 * (`openid`/`profile`/`email`), which hold no API access.
 *
 * Exported so `auth login --scope` can complete scope values and warn about
 * ones it doesn't know. It still requests an unknown scope, so a new Sentry
 * scope works before `@sentry/api` lists it.
 */
export const SENTRY_SCOPES: readonly SentryScope[] = API_SCOPES.filter(
  (scope) => !OIDC_SCOPES.has(scope),
);

const KNOWN_SCOPES = new Set<string>(SENTRY_SCOPES);

// Actions not listed here, such as `invite` or `releases`, rank between read
// and write.
const ACTION_RANK: Record<string, number> = { read: 0, write: 2, admin: 3 };

function actionRank(scope: string): number {
  return ACTION_RANK[scope.slice(scope.indexOf(":") + 1)] ?? 1;
}

/**
 * Pick the least privileged known scope, such as `event:read` from
 * `event:admin, event:read, event:write`. Sentry lists accepted scopes
 * alphabetically, so `admin` comes before `read` and `write`.
 */
export function leastPrivilegedScope(
  scopes: readonly string[],
): string | undefined {
  return scopes
    .filter((scope) => KNOWN_SCOPES.has(scope))
    .sort((a, b) => actionRank(a) - actionRank(b))[0];
}

// Explicit alternation (not `<ns>:<action>` product) rejects nonexistent
// combinations like `release:write` or `alerts:admin`. `:` is not a
// regex metachar so no escaping needed.
const KNOWN_SCOPE_RE = new RegExp(`\\b(?:${SENTRY_SCOPES.join("|")})\\b`, "gi");

const SCOPE_FIELD_NAMES = ["required", "requiredScopes", "scopes"] as const;

/**
 * Extract Sentry scope identifiers from a 403 response detail.
 *
 * @param detail - ApiError.detail value; string, object, or undefined
 * @returns Deduplicated, source-ordered scope identifiers. Empty when none found.
 */
export function extractRequiredScopes(detail: unknown): string[] {
  if (!detail) {
    return [];
  }
  const serializedDetail =
    typeof detail === "string" ? detail : JSON.stringify(detail);
  if (isMemberProjectCreationPolicy(serializedDetail)) {
    return [];
  }
  if (typeof detail === "object") {
    const fromFields = extractFromRecord(detail as Record<string, unknown>);
    if (fromFields.length > 0) {
      return fromFields;
    }
    // Fall back to scanning the serialized form to catch non-standard keys.
    return extractFromText(JSON.stringify(detail));
  }
  if (typeof detail === "string") {
    return extractFromText(detail);
  }
  return [];
}

/** A role/policy denial can mention scope names without a token lacking them. */
function isMemberProjectCreationPolicy(detail: string): boolean {
  const normalized = detail.toLowerCase();
  return (
    normalized.includes("disabled this feature for members") ||
    normalized.includes("org-level policy setting, not an auth issue")
  );
}

function extractFromRecord(record: Record<string, unknown>): string[] {
  for (const field of SCOPE_FIELD_NAMES) {
    const value = record[field];
    if (!Array.isArray(value)) {
      continue;
    }
    const scopes = collectScopesFromArray(value);
    if (scopes.length > 0) {
      return [...new Set(scopes)];
    }
  }
  return [];
}

/** Accepts both bare strings and `{scope: "..."}` objects. */
function collectScopesFromArray(entries: unknown[]): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    const scope = extractScopeCandidate(entry);
    if (scope && matchesKnownScope(scope)) {
      out.push(scope.toLowerCase());
    }
  }
  return out;
}

function extractScopeCandidate(entry: unknown): string | undefined {
  if (typeof entry === "string") {
    return entry;
  }
  if (
    entry &&
    typeof entry === "object" &&
    "scope" in entry &&
    typeof entry.scope === "string"
  ) {
    return (entry as { scope: string }).scope;
  }
  return;
}

/** Tests + resets the shared `g`-flagged regex. */
function matchesKnownScope(scope: string): boolean {
  const matched = KNOWN_SCOPE_RE.test(scope);
  KNOWN_SCOPE_RE.lastIndex = 0;
  return matched;
}

function extractFromText(text: string): string[] {
  const matches = text.match(KNOWN_SCOPE_RE);
  if (!matches) {
    return [];
  }
  return [...new Set(matches.map((m) => m.toLowerCase()))];
}
