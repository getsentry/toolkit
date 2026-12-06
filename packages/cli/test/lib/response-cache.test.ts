/**
 * Unit Tests for Response Cache
 *
 * Tests the cache lifecycle: store, retrieve, expire, clear, and bypass.
 * Uses isolated temp directories per test to avoid interference.
 */

import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import CachePolicy from "http-cache-semantics";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setAuthToken } from "../../src/lib/db/auth.js";
import {
  buildCacheKey,
  clearResponseCache,
  disableResponseCache,
  getCachedResponse,
  getLastCacheHitAge,
  invalidateCachedResponsesMatching,
  resetCacheState,
  storeCachedResponse,
} from "../../src/lib/response-cache.js";
import { must, useTestConfigDir } from "../helpers.js";

const getConfigDir = useTestConfigDir("response-cache-");

// Reset cache disabled state between tests
let savedNoCache: string | undefined;

beforeEach(() => {
  savedNoCache = process.env["SENTRY_NO_CACHE"];
  delete process.env["SENTRY_NO_CACHE"];
  resetCacheState();
});

afterEach(() => {
  if (savedNoCache !== undefined) {
    process.env["SENTRY_NO_CACHE"] = savedNoCache;
  } else {
    delete process.env["SENTRY_NO_CACHE"];
  }
  resetCacheState();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a mock Response with JSON body and optional headers */
function mockResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

const TEST_URL = "https://us.sentry.io/api/0/organizations/myorg/projects/";
const TEST_METHOD = "GET";
const TEST_BODY = { data: [{ id: 1, name: "test" }] };

// ---------------------------------------------------------------------------
// Store and Retrieve
// ---------------------------------------------------------------------------

describe("store and retrieve", () => {
  test("round-trip: store then retrieve returns same body", async () => {
    const response = mockResponse(TEST_BODY);
    await storeCachedResponse(TEST_METHOD, TEST_URL, {}, response);

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeDefined();
    expect(cached!.status).toBe(200);

    const cachedBody = await cached!.json();
    expect(cachedBody).toEqual(TEST_BODY);
  });

  test("preserves Link header for pagination", async () => {
    const linkHeader =
      '<https://us.sentry.io/api/0/.../?cursor=123:0:0>; rel="next"';
    const response = mockResponse(TEST_BODY, 200, { link: linkHeader });
    await storeCachedResponse(TEST_METHOD, TEST_URL, {}, response);

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeDefined();
    expect(cached!.headers.get("link")).toBe(linkHeader);
  });

  test("cache miss returns undefined", async () => {
    const cached = await getCachedResponse(
      TEST_METHOD,
      "https://us.sentry.io/api/0/organizations/nonexistent/projects/",
      {},
    );
    expect(cached).toBeUndefined();
  });

  test("different URLs produce different cache entries", async () => {
    const url1 = "https://us.sentry.io/api/0/organizations/org1/projects/";
    const url2 = "https://us.sentry.io/api/0/organizations/org2/projects/";
    const body1 = { data: "org1" };
    const body2 = { data: "org2" };

    await storeCachedResponse(TEST_METHOD, url1, {}, mockResponse(body1));
    await storeCachedResponse(TEST_METHOD, url2, {}, mockResponse(body2));

    const cached1 = await getCachedResponse(TEST_METHOD, url1, {});
    const cached2 = await getCachedResponse(TEST_METHOD, url2, {});

    expect(await cached1!.json()).toEqual(body1);
    expect(await cached2!.json()).toEqual(body2);
  });

  test("query param order does not affect cache lookup", async () => {
    const url1 = "https://us.sentry.io/api/0/orgs/?a=1&b=2";
    const url2 = "https://us.sentry.io/api/0/orgs/?b=2&a=1";

    await storeCachedResponse(TEST_METHOD, url1, {}, mockResponse(TEST_BODY));

    const cached = await getCachedResponse(TEST_METHOD, url2, {});
    expect(cached).toBeDefined();
    expect(await cached!.json()).toEqual(TEST_BODY);
  });
});

// ---------------------------------------------------------------------------
// Method isolation
// ---------------------------------------------------------------------------

describe("method isolation", () => {
  test("only GET requests are cached", async () => {
    await storeCachedResponse("POST", TEST_URL, {}, mockResponse(TEST_BODY));

    const cached = await getCachedResponse("POST", TEST_URL, {});
    expect(cached).toBeUndefined();
  });

  test("GET lookup does not return POST-stored data", async () => {
    // This is already guaranteed since POST doesn't store, but test explicitly
    await storeCachedResponse("GET", TEST_URL, {}, mockResponse(TEST_BODY));

    // GET should find it
    const getResult = await getCachedResponse("GET", TEST_URL, {});
    expect(getResult).toBeDefined();

    // POST should not even look
    const postResult = await getCachedResponse("POST", TEST_URL, {});
    expect(postResult).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Non-2xx responses
// ---------------------------------------------------------------------------

describe("non-2xx responses", () => {
  test("4xx responses are not cached", async () => {
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse({ detail: "not found" }, 404),
    );

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeUndefined();
  });

  test("5xx responses are not cached", async () => {
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse({ detail: "server error" }, 500),
    );

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Cache-Control: no-store
// ---------------------------------------------------------------------------

describe("Cache-Control: no-store", () => {
  test("responses with no-store are not cached", async () => {
    const response = mockResponse(TEST_BODY, 200, {
      "cache-control": "no-store",
    });
    await storeCachedResponse(TEST_METHOD, TEST_URL, {}, response);

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// clearResponseCache
// ---------------------------------------------------------------------------

describe("clearResponseCache", () => {
  test("removes all cached entries", async () => {
    const url1 = "https://us.sentry.io/api/0/orgs/a/projects/";
    const url2 = "https://us.sentry.io/api/0/orgs/b/projects/";

    await storeCachedResponse(TEST_METHOD, url1, {}, mockResponse({ a: 1 }));
    await storeCachedResponse(TEST_METHOD, url2, {}, mockResponse({ b: 2 }));

    // Verify entries exist
    expect(await getCachedResponse(TEST_METHOD, url1, {})).toBeDefined();

    await clearResponseCache();

    // Verify all cleared
    expect(await getCachedResponse(TEST_METHOD, url1, {})).toBeUndefined();
    expect(await getCachedResponse(TEST_METHOD, url2, {})).toBeUndefined();
  });

  test("is idempotent — clearing empty cache does not throw", async () => {
    await clearResponseCache();
    await clearResponseCache();
    // No error
  });
});

// ---------------------------------------------------------------------------
// Cache bypass
// ---------------------------------------------------------------------------

describe("cache bypass", () => {
  test("SENTRY_NO_CACHE=1 bypasses cache reads", async () => {
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse(TEST_BODY),
    );

    process.env["SENTRY_NO_CACHE"] = "1";

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeUndefined();
  });

  test("SENTRY_NO_CACHE=1 bypasses cache writes", async () => {
    process.env["SENTRY_NO_CACHE"] = "1";

    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse(TEST_BODY),
    );

    // Remove the bypass to verify nothing was written
    delete process.env["SENTRY_NO_CACHE"];

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeUndefined();
  });

  test("--fresh bypasses cache reads", async () => {
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse(TEST_BODY),
    );

    disableResponseCache();

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeUndefined();
  });

  test("--fresh still allows cache writes", async () => {
    disableResponseCache();

    const freshBody = { data: "fresh" };
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse(freshBody),
    );

    // Re-enable cache reads to verify the write succeeded
    resetCacheState();

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeDefined();
    expect(await cached!.json()).toEqual(freshBody);
  });

  test("--fresh round-trip: stale entry is replaced by fresh response", async () => {
    const staleBody = { data: "stale" };
    const freshBody = { data: "fresh" };

    // Store initial stale entry
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse(staleBody),
    );

    // Activate --fresh: reads are bypassed, but writes still go through
    disableResponseCache();

    // Verify stale entry is not served
    const duringFresh = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(duringFresh).toBeUndefined();

    // Store fresh response (overwrites the stale entry)
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse(freshBody),
    );

    // Re-enable cache reads (simulates next invocation without --fresh)
    resetCacheState();

    // Verify fresh data is served from cache
    const afterFresh = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(afterFresh).toBeDefined();
    expect(await afterFresh!.json()).toEqual(freshBody);
  });
});

// ---------------------------------------------------------------------------
// buildCacheKey — key derivation is tested in toolkit-core; this covers the
// CLI wrapper's default identity, taken from the active login
// ---------------------------------------------------------------------------

describe("buildCacheKey", () => {
  test("different identities produce different keys for the same URL", async () => {
    // Switching accounts must route reads/writes through a different
    // namespace so users never see each other's cached data.
    setAuthToken("alice_access", 3600, "alice_refresh");
    const aliceKey = await buildCacheKey("GET", TEST_URL);
    setAuthToken("bob_access", 3600, "bob_refresh");
    const bobKey = await buildCacheKey("GET", TEST_URL);
    expect(aliceKey).not.toBe(bobKey);
  });
});

// ---------------------------------------------------------------------------
// Invalid URL handling (CLI-GC)
// ---------------------------------------------------------------------------

describe("invalid URL handling", () => {
  test("getCachedResponse skips cache for malformed URLs", async () => {
    const result = await getCachedResponse("GET", "not-a-valid-url", {});
    expect(result).toBeUndefined();
  });

  test("storeCachedResponse skips cache for malformed URLs", async () => {
    // Should not throw — just silently skip
    await storeCachedResponse(
      "GET",
      "not-a-valid-url",
      {},
      mockResponse({ ok: true }),
    );
  });
});

// ---------------------------------------------------------------------------
// No-cache tier (polling endpoints)
// ---------------------------------------------------------------------------

describe("no-cache tier", () => {
  test("autofix URLs are not cached", async () => {
    const autofixUrl =
      "https://us.sentry.io/api/0/organizations/myorg/issues/123/autofix/";
    await storeCachedResponse(
      TEST_METHOD,
      autofixUrl,
      {},
      mockResponse({ autofix: { status: "PROCESSING" } }),
    );

    const cached = await getCachedResponse(TEST_METHOD, autofixUrl, {});
    expect(cached).toBeUndefined();
  });

  test("root-cause URLs are not cached", async () => {
    const rootCauseUrl =
      "https://us.sentry.io/api/0/organizations/myorg/issues/123/root-cause/";
    await storeCachedResponse(
      TEST_METHOD,
      rootCauseUrl,
      {},
      mockResponse({ cause: "something" }),
    );

    const cached = await getCachedResponse(TEST_METHOD, rootCauseUrl, {});
    expect(cached).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Fallback TTL tiers
// ---------------------------------------------------------------------------

describe("fallback TTL tiers", () => {
  const MINUTE = 60 * 1000;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function isCachedAfter(url: string, elapsedMs: number) {
    await storeCachedResponse(TEST_METHOD, url, {}, mockResponse(TEST_BODY));
    vi.setSystemTime(Date.now() + elapsedMs);
    return (await getCachedResponse(TEST_METHOD, url, {})) !== undefined;
  }

  test("organization event details are reused for up to 5 minutes", async () => {
    const url =
      "https://us.sentry.io/api/0/organizations/myorg/events/proj:abc123/";
    expect(await isCachedAfter(url, 4 * MINUTE)).toBe(true);
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    expect(await getCachedResponse(TEST_METHOD, url, {})).toBeUndefined();
  });

  test("an issue's latest event expires after 60 seconds", async () => {
    const url =
      "https://us.sentry.io/api/0/organizations/myorg/issues/123/events/latest/";
    expect(await isCachedAfter(url, 2 * MINUTE)).toBe(false);
  });

  test("project event details expire after 60 seconds", async () => {
    const url =
      "https://us.sentry.io/api/0/projects/myorg/myproject/events/abc123/";
    expect(await isCachedAfter(url, 2 * MINUTE)).toBe(false);
  });

  test("full traces expire after 60 seconds", async () => {
    const url = `https://us.sentry.io/api/0/organizations/myorg/trace/${"a".repeat(32)}/`;
    expect(await isCachedAfter(url, 2 * MINUTE)).toBe(false);
  });

  test("server max-age still wins over the fallback tier", async () => {
    const url =
      "https://us.sentry.io/api/0/organizations/myorg/issues/123/events/latest/";
    await storeCachedResponse(
      TEST_METHOD,
      url,
      {},
      mockResponse(TEST_BODY, 200, { "cache-control": "private, max-age=300" }),
    );
    vi.setSystemTime(Date.now() + 4 * MINUTE);
    expect(await getCachedResponse(TEST_METHOD, url, {})).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// File structure
// ---------------------------------------------------------------------------

describe("file structure", () => {
  test("creates cache directory under config dir", async () => {
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse(TEST_BODY),
    );

    const cacheDir = join(getConfigDir(), "cache", "api-responses");
    const files = await readdir(cacheDir);
    expect(files.length).toBe(1);
    expect(files[0]).toMatch(/^[0-9a-f]{64}\.v2\.json$/);
  });

  test("atomic write leaves no temp file behind on success", async () => {
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse(TEST_BODY),
    );

    const cacheDir = join(getConfigDir(), "cache", "api-responses");
    const files = await readdir(cacheDir);
    // Exactly the final .json file — the temp file was renamed into place.
    expect(files.every((f) => f.endsWith(".json"))).toBe(true);
    expect(files.some((f) => f.endsWith(".tmp"))).toBe(false);
  });

  test("deletes the directory older CLIs cached raw tokens in", async () => {
    const legacyDir = join(getConfigDir(), "cache", "responses");
    await mkdir(legacyDir, { recursive: true });
    await writeFile(join(legacyDir, "entry.v2.json"), "{}");

    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      mockResponse(TEST_BODY),
    );

    await vi.waitFor(async () => {
      await expect(readdir(legacyDir)).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  });
});

// ---------------------------------------------------------------------------
// Atomic write / torn-read regression (getsentry/cli#1056)
//
// A write fires cleanupCache() fire-and-forget at 10% probability. Before
// atomic writes, a second write to the same key could be read mid-overwrite by
// that cleanup sweep, fail to JSON.parse, and be deleted as "corrupted" —
// losing a valid entry. This loop exercises the exact store→overwrite→read
// sequence many times so the probabilistic cleanup is virtually guaranteed to
// fire; every iteration must still serve the fresh value.
// ---------------------------------------------------------------------------

describe("atomic write regression", () => {
  test("repeated overwrite-then-read never loses the entry", async () => {
    for (let i = 0; i < 50; i++) {
      // oxlint-disable-next-line no-await-in-loop -- overwrite-then-read on one cache entry is the regression
      await storeCachedResponse(
        TEST_METHOD,
        TEST_URL,
        {},
        mockResponse({ data: `stale-${i}` }),
      );
      const freshBody = { data: `fresh-${i}` };
      // oxlint-disable-next-line no-await-in-loop -- overwrite-then-read on one cache entry is the regression
      await storeCachedResponse(
        TEST_METHOD,
        TEST_URL,
        {},
        mockResponse(freshBody),
      );

      // oxlint-disable-next-line no-await-in-loop -- overwrite-then-read on one cache entry is the regression
      const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
      expect(cached).toBeDefined();
      // oxlint-disable-next-line no-await-in-loop -- overwrite-then-read on one cache entry is the regression
      expect(await cached!.json()).toEqual(freshBody);
    }
  });
});

// ---------------------------------------------------------------------------
// Prefix-based invalidation + identity isolation (getsentry/cli#788 follow-up)
// ---------------------------------------------------------------------------

describe("invalidateCachedResponsesMatching", () => {
  const ORG_PREFIX = "https://us.sentry.io/api/0/organizations/myorg/projects/";
  const ORG_LIST_URL = `${ORG_PREFIX}?cursor=abc`;
  const OTHER_PREFIX =
    "https://us.sentry.io/api/0/organizations/other-org/projects/";

  test("removes entries whose URL matches the prefix", async () => {
    await storeCachedResponse(
      "GET",
      ORG_LIST_URL,
      {},
      mockResponse({ matched: true }),
    );
    await storeCachedResponse(
      "GET",
      `${OTHER_PREFIX}?cursor=def`,
      {},
      mockResponse({ matched: false }),
    );

    await invalidateCachedResponsesMatching(ORG_PREFIX);

    // The matching entry is gone; the other org's entry survives.
    expect(await getCachedResponse("GET", ORG_LIST_URL, {})).toBeUndefined();
    const survivor = await getCachedResponse(
      "GET",
      `${OTHER_PREFIX}?cursor=def`,
      {},
    );
    expect(survivor).toBeDefined();
  });

  test("does not delete entries belonging to a different identity", async () => {
    // A writes a cache entry, B sweeps the same URL prefix; A's entry
    // must survive because B can only see its own identity's files.
    setAuthToken("identity-a", 3600, "refresh-a");
    await storeCachedResponse(
      "GET",
      ORG_LIST_URL,
      {},
      mockResponse({ owner: "a" }),
    );
    expect(await getCachedResponse("GET", ORG_LIST_URL, {})).toBeDefined();

    setAuthToken("identity-b", 3600, "refresh-b");
    await invalidateCachedResponsesMatching(ORG_PREFIX);

    setAuthToken("identity-a", 3600, "refresh-a");
    expect(await getCachedResponse("GET", ORG_LIST_URL, {})).toBeDefined();
  });

  test("is a no-op when the cache dir does not exist", async () => {
    await invalidateCachedResponsesMatching(ORG_PREFIX);
  });
});

// ---------------------------------------------------------------------------
// Regression: prefix-sweep must catch query-string variants
// (sentry-bot finding on #788 — `getIssue` caches under
// `/issues/{id}/?collapse=stats&...` so exact-match invalidation of
// `/issues/{id}/` would silently fail to clear the stale entry.)
// ---------------------------------------------------------------------------

describe("invalidateCachedResponsesMatching with query params", () => {
  const DETAIL_BASE =
    "https://us.sentry.io/api/0/organizations/acme/issues/12345/";

  test("clears entries cached with varying query parameters", async () => {
    await storeCachedResponse(
      "GET",
      `${DETAIL_BASE}?collapse=stats&collapse=lifetime`,
      {},
      mockResponse({ id: "12345" }),
    );
    expect(
      await getCachedResponse(
        "GET",
        `${DETAIL_BASE}?collapse=stats&collapse=lifetime`,
        {},
      ),
    ).toBeDefined();

    // Mutation-side invalidator uses the base URL (no params).
    await invalidateCachedResponsesMatching(DETAIL_BASE);

    expect(
      await getCachedResponse(
        "GET",
        `${DETAIL_BASE}?collapse=stats&collapse=lifetime`,
        {},
      ),
    ).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Compressed entries and entries from older CLI versions
// ---------------------------------------------------------------------------

describe("entry format", () => {
  const cacheDir = () => join(getConfigDir(), "cache", "api-responses");

  test("stores a compressed body and serves it byte for byte", async () => {
    // Whitespace and key order survive, which re-serialized JSON would lose.
    const text = `{ "issues": ${JSON.stringify(
      Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        status: "unresolved",
      })),
    )} }`;
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      new Response(text, { headers: { "content-type": "application/json" } }),
    );

    const [file] = await readdir(cacheDir());
    const raw = await readFile(join(cacheDir(), must(file)), "utf-8");
    const stored = JSON.parse(raw) as { body: { encoding: string } };
    expect(["zstd", "br"]).toContain(stored.body.encoding);
    expect(raw.length).toBeLessThan(text.length);

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(await cached!.text()).toBe(text);
  });

  test("does not cache a body that is not JSON", async () => {
    await storeCachedResponse(
      TEST_METHOD,
      TEST_URL,
      {},
      new Response("<html>maintenance</html>", { status: 200 }),
    );

    expect(await getCachedResponse(TEST_METHOD, TEST_URL, {})).toBeUndefined();
  });

  /** Write an entry the way CLI versions before compression did. */
  async function writeLegacyEntry(url: string, body: unknown): Promise<string> {
    const key = await buildCacheKey(TEST_METHOD, url);
    const policy = new CachePolicy(
      { url, method: "GET", headers: {} },
      { status: 200, headers: { "content-type": "application/json" } },
      { shared: false },
    );
    const now = Date.now();
    await mkdir(cacheDir(), { recursive: true });
    const path = join(cacheDir(), `${key}.json`);
    await writeFile(
      path,
      JSON.stringify({
        policy: policy.toObject(),
        body,
        status: 200,
        headers: { link: '<https://us.sentry.io/next>; rel="next"' },
        url,
        identity: undefined,
        createdAt: now,
        expiresAt: now + 60_000,
      }),
    );
    return path;
  }

  test("serves an entry written by an older CLI version", async () => {
    await writeLegacyEntry(TEST_URL, TEST_BODY);

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});

    expect(await cached!.json()).toEqual(TEST_BODY);
    expect(cached!.headers.get("link")).toContain('rel="next"');
  });

  test("replaces an older CLI version's entry when storing", async () => {
    const legacyPath = await writeLegacyEntry(TEST_URL, { stale: true });
    const fresh = { stale: false };

    await storeCachedResponse(TEST_METHOD, TEST_URL, {}, mockResponse(fresh));

    const files = await readdir(cacheDir());
    expect(files).not.toContain(legacyPath.split("/").at(-1));
    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(await cached!.json()).toEqual(fresh);
  });

  test("clamps lastHitAgeMs to 0 when a cached entry has a future createdAt timestamp", async () => {
    const key = await buildCacheKey(TEST_METHOD, TEST_URL);
    const policy = new CachePolicy(
      { url: TEST_URL, method: "GET", headers: {} },
      { status: 200, headers: { "content-type": "application/json" } },
      { shared: false },
    );
    const future = Date.now() + 60_000;
    await mkdir(cacheDir(), { recursive: true });
    await writeFile(
      join(cacheDir(), `${key}.json`),
      JSON.stringify({
        policy: policy.toObject(),
        body: TEST_BODY,
        status: 200,
        headers: {},
        url: TEST_URL,
        identity: undefined,
        createdAt: future,
        expiresAt: future + 60_000,
      }),
    );

    const cached = await getCachedResponse(TEST_METHOD, TEST_URL, {});
    expect(cached).toBeDefined();
    expect(getLastCacheHitAge()).toBe(0);
  });

  test("treats unreadable cache entry as a miss even when deleting it fails", async () => {
    const key = await buildCacheKey(TEST_METHOD, TEST_URL);
    await mkdir(cacheDir(), { recursive: true });
    const entryPath = join(cacheDir(), `${key}.json`);
    // Valid JSON wrapper with invalid body encoding forces lookupResponse to throw.
    await writeFile(
      entryPath,
      JSON.stringify({
        policy: "corrupt-policy",
        body: { encoding: "unknown", data: "!!!" },
        status: 200,
        headers: {},
        url: TEST_URL,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
    );

    const canLockDir = process.platform !== "win32" && process.getuid?.() !== 0;
    if (canLockDir) {
      await chmod(cacheDir(), 0o555);
      try {
        expect(
          await getCachedResponse(TEST_METHOD, TEST_URL, {}),
        ).toBeUndefined();
      } finally {
        await chmod(cacheDir(), 0o755);
      }
    } else {
      expect(
        await getCachedResponse(TEST_METHOD, TEST_URL, {}),
      ).toBeUndefined();
    }
  });
});
