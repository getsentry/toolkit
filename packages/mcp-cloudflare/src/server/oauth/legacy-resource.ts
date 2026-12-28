import { getProviderResource, toProviderResource } from "./resource";

/**
 * Moves grants and access tokens stored by workers-oauth-provider 0.x onto
 * the one resource 1.x binds them to.
 *
 * 0.x stored the `resource` the client sent, as sent: the URL it dialed,
 * with its query (`/mcp?utm_source=plugin`) or org/project path
 * (`/mcp/<org>`). 1.x compares the stored value exactly with the configured
 * resource, `${origin}/mcp`, so those grants fail refresh with
 * `invalid_grant` (`grant_audience_unbound`) and their access tokens fail
 * with 401 (`token_audience_unbound`). Each of those values names this
 * server's MCP endpoint, and the org/project scope of the URL already lives
 * in the grant props, so the stored value can be rewritten to the provider
 * resource without changing what the grant allows.
 *
 * The provider stores `resource` (grants) and `audience` (access tokens) as
 * plain fields next to the encrypted props, so the rewrite needs no keys.
 */

/** The provider's reasons for a grant or token stored for another resource. */
export const LEGACY_RESOURCE_REASONS: ReadonlySet<string> = new Set([
  "grant_audience_unbound",
  "token_audience_unbound",
]);

// KV refuses an absolute expiration less than 60 seconds away.
const KV_MIN_EXPIRATION_SECONDS = 60;
const KV_EXPIRATION_MARGIN_SECONDS = 30;

// The fields of the provider's stored records this module reads; the rest
// are written back unchanged.
interface StoredToken {
  audience?: unknown;
  expiresAt?: unknown;
  [field: string]: unknown;
}

interface StoredGrant {
  resource?: unknown;
  expiresAt?: unknown;
  refreshTokenId?: unknown;
  previousRefreshTokenId?: unknown;
  [field: string]: unknown;
}

// "access" rather than "token": the default scrubber filters values that
// contain "token".
export type LegacyResourceRebind = "grant" | "access";

/**
 * The provider resource to store in place of `stored`, when `stored` is a
 * 0.x value that names an MCP URL on this server in another form. Returns
 * undefined for the provider resource itself, a missing value, and anything
 * that names another server or path.
 */
export function legacyResourceTarget(
  stored: unknown,
  requestUrl: URL,
): string | undefined {
  const target = getProviderResource(requestUrl.origin);
  const values =
    typeof stored === "string"
      ? [stored]
      : Array.isArray(stored) &&
          stored.length > 0 &&
          stored.every((value) => typeof value === "string")
        ? stored
        : undefined;
  if (!values || stored === target) {
    return undefined;
  }
  return values.every(
    (value) => toProviderResource(value, requestUrl) === target,
  )
    ? target
    : undefined;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * The provider credential a request presents: the refresh token of a
 * refresh request at the token endpoint, or the bearer token of an MCP
 * request. Reads a clone, so the request stays readable.
 */
async function readPresentedCredential(
  request: Request,
  url: URL,
): Promise<{ kind: "refresh" | "access"; credential: string } | undefined> {
  if (url.pathname === "/oauth/token") {
    const contentType = request.headers.get("Content-Type") ?? "";
    if (
      request.method !== "POST" ||
      !contentType.includes("application/x-www-form-urlencoded")
    ) {
      return undefined;
    }
    const body = new URLSearchParams(await request.clone().text());
    const credential = body.get("refresh_token");
    return body.get("grant_type") === "refresh_token" && credential
      ? { kind: "refresh", credential }
      : undefined;
  }
  const credential = /^Bearer (.+)$/i.exec(
    request.headers.get("Authorization") ?? "",
  )?.[1];
  return credential ? { kind: "access", credential } : undefined;
}

function expirationOption(
  expiresAt: unknown,
  now: number,
): { expiration?: number } | undefined {
  if (expiresAt === undefined) {
    return {};
  }
  if (
    typeof expiresAt !== "number" ||
    expiresAt < now + KV_MIN_EXPIRATION_SECONDS + KV_EXPIRATION_MARGIN_SECONDS
  ) {
    // Expired or about to: leave it to KV and the provider.
    return undefined;
  }
  return { expiration: expiresAt };
}

/**
 * Rewrites the 0.x resource of the grant (and, for an MCP request, the
 * access token) that the request's credential belongs to. Only records the
 * presented credential proves possession of are touched: the access token
 * record is found by the hash of the token, and a refresh token must match
 * the grant's current or previous refresh token. Returns what was rewritten,
 * so the caller can replay the request.
 */
export async function rebindLegacyResource(
  request: Request,
  kv: KVNamespace,
): Promise<LegacyResourceRebind | undefined> {
  const url = new URL(request.url);
  const presented = await readPresentedCredential(request, url);
  if (!presented) {
    return undefined;
  }
  const parts = presented.credential.split(":");
  if (parts.length !== 3 || parts.some((part) => part === "")) {
    return undefined;
  }
  const [userId, grantId] = parts;
  const credentialId = await sha256Hex(presented.credential);
  const now = Math.floor(Date.now() / 1000);
  let rebound: LegacyResourceRebind | undefined;

  if (presented.kind === "access") {
    const tokenKey = `token:${userId}:${grantId}:${credentialId}`;
    const token = await kv.get<StoredToken>(tokenKey, { type: "json" });
    if (!token) {
      return undefined;
    }
    const target = legacyResourceTarget(token.audience, url);
    const expiry = expirationOption(token.expiresAt, now);
    if (target && expiry) {
      await kv.put(
        tokenKey,
        JSON.stringify({ ...token, audience: target }),
        expiry,
      );
      rebound = "access";
    }
  }

  const grantKey = `grant:${userId}:${grantId}`;
  const { value: grant, metadata } = await kv.getWithMetadata<StoredGrant>(
    grantKey,
    { type: "json" },
  );
  if (!grant) {
    return rebound;
  }
  if (
    presented.kind === "refresh" &&
    grant.refreshTokenId !== credentialId &&
    grant.previousRefreshTokenId !== credentialId
  ) {
    return undefined;
  }
  const target = legacyResourceTarget(grant.resource, url);
  const expiry = expirationOption(grant.expiresAt, now);
  if (target && expiry) {
    await kv.put(grantKey, JSON.stringify({ ...grant, resource: target }), {
      ...expiry,
      // The provider lists grants by key metadata; keep it.
      ...(metadata ? { metadata } : {}),
    });
    rebound ??= "grant";
  }
  return rebound;
}
