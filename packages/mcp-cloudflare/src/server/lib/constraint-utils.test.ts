import { afterEach, assert, describe, it, expect, vi } from "vitest";
import "urlpattern-polyfill";
import {
  verifyConstraintsAccess,
  type CachedConstraints,
  type CacheOptions,
} from "./constraint-utils";

const { logIssue, logWarn } = vi.hoisted(() => ({
  logIssue: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock("@sentry/mcp-core/telem/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/mcp-core/telem/logging")>()),
  logIssue,
  logWarn,
}));

/**
 * Create a mock KVNamespace for testing cache behavior.
 */
function createMockKV(options?: {
  getResult?: CachedConstraints | null;
  getError?: Error;
  putError?: Error;
}): KVNamespace {
  const entries = new Map<
    string,
    { value: CachedConstraints; expiresAt: number }
  >();
  return {
    get: vi.fn().mockImplementation(async (key: string) => {
      if (options?.getError) throw options.getError;
      const entry = entries.get(key);
      if (entry) {
        return Date.now() < entry.expiresAt ? entry.value : null;
      }
      return options?.getResult ?? null;
    }),
    put: vi
      .fn()
      .mockImplementation(
        async (
          key: string,
          value: string,
          { expirationTtl }: { expirationTtl: number },
        ) => {
          if (options?.putError) throw options.putError;
          entries.set(key, {
            value: JSON.parse(value),
            expiresAt: Date.now() + expirationTtl * 1000,
          });
        },
      ),
    delete: vi.fn(),
    list: vi.fn(),
    getWithMetadata: vi.fn(),
  };
}

/**
 * Override the project HTTP response while keeping the shared org interceptor.
 * The Node-side fetchMock cannot follow workerd's fake timeout clock.
 */
function mockProjectResponse(
  respond: (url: URL) => Response | Promise<Response>,
) {
  const originalFetch = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const projectUrl =
      "https://us.sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/";
    if (url === projectUrl || url === `${projectUrl}?collapse=organization`) {
      return Promise.resolve(respond(new URL(url)));
    }
    return originalFetch(input, init);
  });
}

/** Returns the arguments of a mock's nth call (0-based), failing if absent. */
function nthCall<Args extends unknown[]>(
  fn: { mock: { calls: Args[] } },
  index: number,
): Args {
  const call = fn.mock.calls[index];
  assert(call, `expected mock call #${index + 1}`);
  return call;
}

describe("verifyConstraintsAccess", () => {
  const token = "test-token";
  const host = "sentry.io";

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("returns ok with empty constraints when no org constraint provided", async () => {
    const result = await verifyConstraintsAccess(
      { organizationSlug: null, projectSlug: null },
      { accessToken: token, sentryHost: host },
    );
    expect(result).toEqual({
      ok: true,
      constraints: {
        organizationSlug: null,
        projectSlug: null,
        regionUrl: null,
      },
    });
  });

  it("fails when access token is missing, null, undefined, or empty", async () => {
    const testCases = [
      { accessToken: "", label: "empty" },
      { accessToken: null, label: "null" },
      { accessToken: undefined, label: "undefined" },
    ];

    await Promise.all(
      testCases.map(async ({ accessToken }) => {
        const result = await verifyConstraintsAccess(
          { organizationSlug: "org", projectSlug: null },
          { accessToken, sentryHost: host },
        );
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.status).toBe(401);
          expect(result.message).toBe(
            "Missing access token for constraint verification",
          );
        }
      }),
    );
  });

  it("successfully verifies org access and returns constraints with regionUrl", async () => {
    const result = await verifyConstraintsAccess(
      { organizationSlug: "sentry-mcp-evals", projectSlug: null },
      { accessToken: token, sentryHost: host },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.constraints).toEqual({
        organizationSlug: "sentry-mcp-evals",
        projectSlug: null,
        regionUrl: "https://us.sentry.io",
        projectCapabilities: null,
        organizationFeatures: null,
      });
    }
  });

  it("successfully verifies org and project access", async () => {
    const result = await verifyConstraintsAccess(
      { organizationSlug: "sentry-mcp-evals", projectSlug: "cloudflare-mcp" },
      { accessToken: token, sentryHost: host },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.constraints).toEqual({
        organizationSlug: "sentry-mcp-evals",
        projectSlug: "cloudflare-mcp",
        regionUrl: "https://us.sentry.io",
        projectCapabilities: {
          profiles: false,
          replays: false,
          logs: false,
          traces: false,
        },
        organizationFeatures: null,
      });
    }
  });

  it("collapses organization metadata while preserving project capabilities", async () => {
    let projectUrl: URL | undefined;
    mockProjectResponse((url) => {
      projectUrl = url;
      return Response.json({
        id: "123",
        slug: "cloudflare-mcp",
        name: "Cloudflare MCP",
        organization: { id: "456", slug: "sentry-mcp-evals" },
        hasProfiles: true,
        hasReplays: false,
        hasLogs: true,
        firstTransactionEvent: false,
      });
    });

    const result = await verifyConstraintsAccess(
      { organizationSlug: "sentry-mcp-evals", projectSlug: "cloudflare-mcp" },
      { accessToken: token, sentryHost: host },
    );

    expect(projectUrl?.searchParams.get("collapse")).toBe("organization");
    expect(result).toEqual({
      ok: true,
      constraints: {
        organizationSlug: "sentry-mcp-evals",
        projectSlug: "cloudflare-mcp",
        regionUrl: "https://us.sentry.io",
        projectCapabilities: {
          profiles: true,
          replays: false,
          logs: true,
          traces: false,
        },
        organizationFeatures: null,
      },
    });
  });

  it("requests the organization's feature flags without its projects and teams", async () => {
    const requested: URL[] = [];
    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      requested.push(new URL(input instanceof Request ? input.url : input));
      return originalFetch(input, init);
    });

    const result = await verifyConstraintsAccess(
      { organizationSlug: "sentry-mcp-evals", projectSlug: null },
      { accessToken: token, sentryHost: host },
    );

    expect(result.ok).toBe(true);
    expect(requested.map((url) => `${url.pathname}${url.search}`)).toEqual([
      "/api/0/organizations/sentry-mcp-evals/?include_feature_flags=1&detailed=0",
    ]);
  });

  it("returns and caches the organization's feature flags", async () => {
    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === "/api/0/organizations/sentry-mcp-evals/") {
        return Promise.resolve(
          Response.json({
            id: "1",
            slug: "sentry-mcp-evals",
            name: "Sentry MCP Evals",
            links: {
              regionUrl: "https://us.sentry.io",
              organizationUrl: "https://sentry-mcp-evals.sentry.io",
            },
            features: ["investigations", "seer-explorer"],
          }),
        );
      }
      return originalFetch(input, init);
    });
    const kv = createMockKV();
    const cache: CacheOptions = {
      kv,
      userId: "features-user",
      waitUntil: vi.fn(),
    };
    const constraints = {
      organizationSlug: "sentry-mcp-evals",
      projectSlug: null,
    };
    const options = { accessToken: token, sentryHost: host, cache };

    const result = await verifyConstraintsAccess(constraints, options);

    expect(result).toMatchObject({
      ok: true,
      constraints: {
        organizationFeatures: ["investigations", "seer-explorer"],
      },
    });
    await nthCall(vi.mocked(cache.waitUntil), 0)[0];
    vi.mocked(globalThis.fetch).mockClear();
    expect(await verifyConstraintsAccess(constraints, options)).toEqual(result);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("fails when org does not exist", async () => {
    const result = await verifyConstraintsAccess(
      { organizationSlug: "nonexistent-org", projectSlug: null },
      { accessToken: token, sentryHost: host },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(404);
      expect(result.message).toBe("Organization 'nonexistent-org' not found");
    }
  });

  it("fails when project does not exist", async () => {
    const result = await verifyConstraintsAccess(
      {
        organizationSlug: "sentry-mcp-evals",
        projectSlug: "nonexistent-project",
      },
      { accessToken: token, sentryHost: host },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(404);
      expect(result.message).toBe(
        "Project 'nonexistent-project' not found in organization 'sentry-mcp-evals'",
      );
    }
  });

  describe("numeric project ID", () => {
    const projectId = "4509062593708032";
    const projectUrl = `https://us.sentry.io/api/0/projects/sentry-mcp-evals/${projectId}/`;

    /** Answer the project lookup by ID with the project's slug. */
    function mockProjectById() {
      const originalFetch = globalThis.fetch;
      return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith(projectUrl)) {
          return Promise.resolve(
            Response.json({
              id: projectId,
              slug: "cloudflare-mcp",
              name: "cloudflare-mcp",
            }),
          );
        }
        return originalFetch(input, init);
      });
    }

    it("returns the project's slug, which tools compare with resources", async () => {
      mockProjectById();

      const result = await verifyConstraintsAccess(
        { organizationSlug: "sentry-mcp-evals", projectSlug: projectId },
        { accessToken: token, sentryHost: host },
      );

      expect(result).toMatchObject({
        ok: true,
        constraints: { projectSlug: "cloudflare-mcp" },
      });
    });

    it("returns the slug from a cache entry written for the ID", async () => {
      mockProjectById();
      const cache: CacheOptions = {
        kv: createMockKV(),
        userId: "user-numeric",
        waitUntil: vi.fn(),
      };
      const verify = () =>
        verifyConstraintsAccess(
          { organizationSlug: "sentry-mcp-evals", projectSlug: projectId },
          { accessToken: token, sentryHost: host, cache },
        );

      await verify();
      await nthCall(vi.mocked(cache.waitUntil), 0)[0];
      const cached = await verify();

      expect(cache.kv.get).toHaveBeenCalledWith(
        `caps:v1:user-numeric:sentry.io:sentry-mcp-evals:project:${projectId}`,
        "json",
      );
      expect(cache.waitUntil).toHaveBeenCalledOnce();
      expect(cached).toMatchObject({
        ok: true,
        constraints: { projectSlug: "cloudflare-mcp" },
      });
    });
  });

  describe("project host", () => {
    /** Answer the org with `regionUrl`, recording each requested URL. */
    function mockOrgRegion(regionUrl: string) {
      const requested: string[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        requested.push(`${url.host}${url.pathname}`);
        if (url.pathname === "/api/0/organizations/acme/") {
          return Response.json({
            id: "1",
            slug: "acme",
            name: "Acme",
            links: { regionUrl, organizationUrl: "https://acme.sentry.io" },
          });
        }
        return Response.json({ id: "2", slug: "web", name: "web" });
      });
      return requested;
    }

    it("asks for the project on the region URL's host as given", async () => {
      const requested = mockOrgRegion("https://region.example.com");
      const result = await verifyConstraintsAccess(
        { organizationSlug: "acme", projectSlug: "web" },
        { accessToken: token, sentryHost: host },
      );
      expect(result.ok).toBe(true);
      expect(requested).toEqual([
        "sentry.io/api/0/organizations/acme/",
        "region.example.com/api/0/projects/acme/web/",
      ]);
    });

    // The organization schema rejects an invalid region URL, so it fails
    // before the project lookup, as it did before the shared lookup.
    it("fails with 502 when the region URL is invalid", async () => {
      const requested = mockOrgRegion("not a url");
      const result = await verifyConstraintsAccess(
        { organizationSlug: "acme", projectSlug: "web" },
        { accessToken: token, sentryHost: host },
      );
      expect(result).toMatchObject({
        ok: false,
        status: 502,
        message: "Failed to verify organization",
      });
      expect(requested).toEqual(["sentry.io/api/0/organizations/acme/"]);
    });
  });

  describe("caching", () => {
    it("preserves verified capabilities when a concurrent request times out later", async () => {
      vi.useFakeTimers();
      let notifyProjectStarted!: () => void;
      const projectStarted = new Promise<void>((resolve) => {
        notifyProjectStarted = resolve;
      });
      const slowProjectResponse = mockProjectResponse(() => {
        notifyProjectStarted();
        return new Promise(() => {});
      });
      const kv = createMockKV();
      const cache: CacheOptions = {
        kv,
        userId: "concurrent-user",
        waitUntil: vi.fn(),
      };
      const constraints = {
        organizationSlug: "sentry-mcp-evals",
        projectSlug: "cloudflare-mcp",
      };
      const options = { accessToken: token, sentryHost: host, cache };

      const slowRequest = verifyConstraintsAccess(constraints, options);
      await projectStarted;
      slowProjectResponse.mockRestore();

      const verified = await verifyConstraintsAccess(constraints, options);
      expect(verified).toMatchObject({
        ok: true,
        constraints: {
          projectCapabilities: {
            profiles: false,
            replays: false,
            logs: false,
            traces: false,
          },
        },
      });
      await nthCall(vi.mocked(cache.waitUntil), 0)[0];

      await vi.advanceTimersByTimeAsync(5000);
      expect(await slowRequest).toMatchObject({
        ok: true,
        constraints: { projectCapabilities: null },
      });
      await nthCall(vi.mocked(cache.waitUntil), 1)[0];

      const apiFetch = vi.spyOn(globalThis, "fetch");
      expect(await verifyConstraintsAccess(constraints, options)).toEqual(
        verified,
      );
      // The late timeout must not shorten the verified entry's lifetime either.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await verifyConstraintsAccess(constraints, options)).toEqual(
        verified,
      );
      expect(apiFetch).not.toHaveBeenCalled();
    });

    it("reuses a project timeout for 60 seconds, then refreshes capabilities", async () => {
      vi.useFakeTimers();
      let notifyProjectStarted!: () => void;
      const projectStarted = new Promise<void>((resolve) => {
        notifyProjectStarted = resolve;
      });
      const projectResponse = mockProjectResponse(() => {
        notifyProjectStarted();
        return new Promise(() => {});
      });
      const kv = createMockKV();
      const cache: CacheOptions = {
        kv,
        userId: "timeout-user",
        waitUntil: vi.fn(),
      };
      const constraints = {
        organizationSlug: "sentry-mcp-evals",
        projectSlug: "cloudflare-mcp",
      };
      const options = { accessToken: token, sentryHost: host, cache };
      const firstRequest = verifyConstraintsAccess(constraints, options);
      await projectStarted;
      await vi.advanceTimersByTimeAsync(5000);

      const timedOut = await firstRequest;
      projectResponse.mockRestore();
      expect(timedOut).toEqual({
        ok: true,
        constraints: {
          ...constraints,
          regionUrl: "https://us.sentry.io",
          projectCapabilities: null,
          organizationFeatures: null,
        },
      });
      // Upstream slowness is a handled fail-open: a warning log, not an issue.
      expect(logIssue).not.toHaveBeenCalled();
      expect(logWarn).toHaveBeenCalledWith("Project verification timed out", {
        loggerScope: ["cloudflare", "constraint-utils"],
        extra: {
          ...constraints,
          regionUrl: "https://us.sentry.io",
          timeoutMs: 5000,
        },
      });
      expect(cache.waitUntil).toHaveBeenCalledOnce();
      await nthCall(vi.mocked(cache.waitUntil), 0)[0];
      expect(kv.put).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        { expirationTtl: 60 },
      );

      const apiFetch = vi.spyOn(globalThis, "fetch");
      await vi.advanceTimersByTimeAsync(59_999);
      expect(await verifyConstraintsAccess(constraints, options)).toEqual(
        timedOut,
      );
      expect(apiFetch).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(await verifyConstraintsAccess(constraints, options)).toMatchObject(
        {
          ok: true,
          constraints: {
            projectCapabilities: {
              profiles: false,
              replays: false,
              logs: false,
              traces: false,
            },
          },
        },
      );
      expect(apiFetch).toHaveBeenCalled();
      await nthCall(vi.mocked(cache.waitUntil), 1)[0];
      expect(kv.put).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.any(String),
        { expirationTtl: 900 },
      );
    });

    it.each([401, 403, 404])(
      "does not cache a project verification failure with HTTP %i",
      async (status) => {
        mockProjectResponse(
          () =>
            new Response(JSON.stringify({ detail: "Project access denied" }), {
              status,
              headers: { "Content-Type": "application/json" },
            }),
        );
        const kv = createMockKV();
        const cache: CacheOptions = {
          kv,
          userId: "denied-user",
          waitUntil: vi.fn(),
        };

        const result = await verifyConstraintsAccess(
          {
            organizationSlug: "sentry-mcp-evals",
            projectSlug: "cloudflare-mcp",
          },
          { accessToken: token, sentryHost: host, cache },
        );

        expect(result).toMatchObject({ ok: false, status });
        expect(kv.put).not.toHaveBeenCalled();
        expect(cache.waitUntil).not.toHaveBeenCalled();
      },
    );

    const cachedData: CachedConstraints = {
      regionUrl: "https://us.sentry.io",
      projectCapabilities: {
        profiles: true,
        replays: false,
        logs: true,
        traces: false,
      },
      cachedAt: Date.now(),
    };

    it("returns cached data without making API calls on cache hit", async () => {
      const mockKV = createMockKV({ getResult: cachedData });
      const cache: CacheOptions = {
        kv: mockKV,
        userId: "user-123",
        waitUntil: vi.fn(),
      };

      const result = await verifyConstraintsAccess(
        { organizationSlug: "sentry-mcp-evals", projectSlug: "cloudflare-mcp" },
        { accessToken: token, sentryHost: host, cache },
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.constraints).toEqual({
          organizationSlug: "sentry-mcp-evals",
          projectSlug: "cloudflare-mcp",
          regionUrl: "https://us.sentry.io",
          projectCapabilities: {
            profiles: true,
            replays: false,
            logs: true,
            traces: false,
          },
          organizationFeatures: null,
        });
      }

      // Verify cache was checked
      expect(mockKV.get).toHaveBeenCalledOnce();
      expect(mockKV.get).toHaveBeenCalledWith(
        "caps:v1:user-123:sentry.io:sentry-mcp-evals:project:cloudflare-mcp",
        "json",
      );

      // Verify no cache write on hit (data already cached)
      expect(mockKV.put).not.toHaveBeenCalled();
    });

    it("fetches from API and populates cache on cache miss", async () => {
      const mockKV = createMockKV({ getResult: null });
      const cache: CacheOptions = {
        kv: mockKV,
        userId: "user-456",
        waitUntil: vi.fn(),
      };

      const result = await verifyConstraintsAccess(
        { organizationSlug: "sentry-mcp-evals", projectSlug: "cloudflare-mcp" },
        { accessToken: token, sentryHost: host, cache },
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        // Should have fetched from API
        expect(result.constraints).toEqual({
          organizationSlug: "sentry-mcp-evals",
          projectSlug: "cloudflare-mcp",
          regionUrl: "https://us.sentry.io",
          projectCapabilities: {
            profiles: false,
            replays: false,
            logs: false,
            traces: false,
          },
          organizationFeatures: null,
        });
      }

      await nthCall(vi.mocked(cache.waitUntil), 0)[0];

      // Verify cache was written with correct key and TTL
      expect(mockKV.put).toHaveBeenCalledOnce();
      expect(mockKV.put).toHaveBeenCalledWith(
        "caps:v1:user-456:sentry.io:sentry-mcp-evals:project:cloudflare-mcp",
        expect.any(String),
        { expirationTtl: 900 },
      );

      // Verify cached data structure
      const cachedJson = nthCall(vi.mocked(mockKV.put), 0)[1] as string;
      const parsed = JSON.parse(cachedJson);
      expect(parsed).toMatchObject({
        regionUrl: "https://us.sentry.io",
        projectCapabilities: {
          profiles: false,
          replays: false,
          logs: false,
          traces: false,
        },
        cachedAt: expect.any(Number),
      });
    });

    it("proceeds without cache when cache read fails", async () => {
      const mockKV = createMockKV({ getError: new Error("KV unavailable") });
      const cache: CacheOptions = {
        kv: mockKV,
        userId: "user-789",
        waitUntil: vi.fn(),
      };

      const result = await verifyConstraintsAccess(
        { organizationSlug: "sentry-mcp-evals", projectSlug: "cloudflare-mcp" },
        { accessToken: token, sentryHost: host, cache },
      );

      // Should still succeed by fetching from API
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.constraints.organizationSlug).toBe("sentry-mcp-evals");
        expect(result.constraints.projectSlug).toBe("cloudflare-mcp");
      }
    });

    it("succeeds even when cache write fails", async () => {
      const mockKV = createMockKV({
        getResult: null,
        putError: new Error("KV write failed"),
      });
      const cache: CacheOptions = {
        kv: mockKV,
        userId: "user-write-fail",
        waitUntil: vi.fn(),
      };

      const result = await verifyConstraintsAccess(
        { organizationSlug: "sentry-mcp-evals", projectSlug: "cloudflare-mcp" },
        { accessToken: token, sentryHost: host, cache },
      );

      // Should still succeed despite cache write failure
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.constraints.organizationSlug).toBe("sentry-mcp-evals");
        expect(result.constraints.projectSlug).toBe("cloudflare-mcp");
      }

      await expect(
        nthCall(vi.mocked(cache.waitUntil), 0)[0],
      ).resolves.toBeUndefined();

      // Verify cache write was attempted
      expect(mockKV.put).toHaveBeenCalledOnce();
    });

    it("uses cache for org-only verification", async () => {
      const orgOnlyCached: CachedConstraints = {
        regionUrl: "https://us.sentry.io",
        projectCapabilities: null,
        cachedAt: Date.now(),
      };
      const mockKV = createMockKV({ getResult: orgOnlyCached });
      const cache: CacheOptions = {
        kv: mockKV,
        userId: "user-org-only",
        waitUntil: vi.fn(),
      };

      const result = await verifyConstraintsAccess(
        { organizationSlug: "sentry-mcp-evals", projectSlug: null },
        { accessToken: token, sentryHost: host, cache },
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.constraints).toEqual({
          organizationSlug: "sentry-mcp-evals",
          projectSlug: null,
          regionUrl: "https://us.sentry.io",
          projectCapabilities: null,
          organizationFeatures: null,
        });
      }

      expect(mockKV.get).toHaveBeenCalledOnce();
      expect(mockKV.get).toHaveBeenCalledWith(
        "caps:v1:user-org-only:sentry.io:sentry-mcp-evals:org",
        "json",
      );
      expect(mockKV.put).not.toHaveBeenCalled();
    });

    it("uses distinct cache keys for org-only and '__org__' project constraints", async () => {
      const mockKV = createMockKV({ getResult: cachedData });
      const cache: CacheOptions = {
        kv: mockKV,
        userId: "user-sentinel",
        waitUntil: vi.fn(),
      };

      const orgOnlyResult = await verifyConstraintsAccess(
        { organizationSlug: "sentry-mcp-evals", projectSlug: null },
        { accessToken: token, sentryHost: host, cache },
      );
      const projectResult = await verifyConstraintsAccess(
        { organizationSlug: "sentry-mcp-evals", projectSlug: "__org__" },
        { accessToken: token, sentryHost: host, cache },
      );

      expect(orgOnlyResult.ok).toBe(true);
      expect(projectResult.ok).toBe(true);
      expect(mockKV.get).toHaveBeenNthCalledWith(
        1,
        "caps:v1:user-sentinel:sentry.io:sentry-mcp-evals:org",
        "json",
      );
      expect(mockKV.get).toHaveBeenNthCalledWith(
        2,
        "caps:v1:user-sentinel:sentry.io:sentry-mcp-evals:project:__org__",
        "json",
      );
    });

    it("writes KV cache after org-only verification on miss", async () => {
      const mockKV = createMockKV({ getResult: null });
      const cache: CacheOptions = {
        kv: mockKV,
        userId: "user-org-cache-write",
        waitUntil: vi.fn(),
      };

      const result = await verifyConstraintsAccess(
        { organizationSlug: "sentry-mcp-evals", projectSlug: null },
        { accessToken: token, sentryHost: host, cache },
      );

      expect(result.ok).toBe(true);
      expect(mockKV.get).toHaveBeenCalledOnce();
      await nthCall(vi.mocked(cache.waitUntil), 0)[0];
      expect(mockKV.put).toHaveBeenCalledOnce();
      expect(mockKV.put).toHaveBeenCalledWith(
        "caps:v1:user-org-cache-write:sentry.io:sentry-mcp-evals:org",
        expect.any(String),
        { expirationTtl: 900 },
      );
      const parsed = JSON.parse(nthCall(vi.mocked(mockKV.put), 0)[1] as string);
      expect(parsed).toMatchObject({
        regionUrl: "https://us.sentry.io",
        projectCapabilities: null,
        cachedAt: expect.any(Number),
      });
    });
  });
});
