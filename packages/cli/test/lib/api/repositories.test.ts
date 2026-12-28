/**
 * Tests for the cached repository helper.
 *
 * Covers the cache-hit / cache-miss paths and the resilience guard that
 * keeps a broken SQLite write from crashing a command whose primary API
 * fetch already succeeded (established project pattern — see AGENTS.md
 * lore on cache-write resilience).
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from "vitest";
import {
  findRepositoryProjects,
  hasTrustedRepositoryLink,
  listRepositoriesCached,
} from "../../../src/lib/api/repositories.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as repoCache from "../../../src/lib/db/repo-cache.js";
import type { SentryRepository } from "../../../src/types/sentry.js";
import { mockFetch, useTestConfigDir } from "../../helpers.js";

function repoApiResponse(
  repos: { name: string; projects?: unknown }[],
): Response {
  const body = repos.map((r) => ({
    ...r,
    id: r.name,
    name: r.name,
    url: `https://github.com/${r.name}`,
    provider: { id: "github", name: "GitHub" },
    status: "active",
  }));
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      Link: '<https://sentry.io/end>; rel="next"; results="false"; cursor=""',
    },
  });
}

describe("listRepositoriesCached", () => {
  useTestConfigDir("repo-cache-");
  let originalFetch: typeof globalThis.fetch;
  let getSpy: MockInstance<(typeof repoCache)["getCachedRepos"]>;
  let setSpy: MockInstance<(typeof repoCache)["setCachedRepos"]>;

  beforeEach(() => {
    setAuthToken("test-token", 3600, "test-refresh");
    originalFetch = globalThis.fetch;
    getSpy = vi.spyOn(repoCache, "getCachedRepos");
    setSpy = vi.spyOn(repoCache, "setCachedRepos");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    getSpy.mockRestore();
    setSpy.mockRestore();
  });

  test("returns cached list without hitting the API on cache hit", async () => {
    const cached: SentryRepository[] = [
      { id: "1", name: "owner/cached" } as unknown as SentryRepository,
    ];
    getSpy.mockReturnValue(cached);
    let fetchCalled = false;
    globalThis.fetch = mockFetch(async () => {
      fetchCalled = true;
      return new Response("[]");
    });

    const result = await listRepositoriesCached("my-org");
    expect(result).toBe(cached);
    expect(fetchCalled).toBe(false);
    expect(setSpy).not.toHaveBeenCalled();
  });

  test("refetches and writes cache on cache miss", async () => {
    getSpy.mockReturnValue(null);
    setSpy.mockImplementation(() => {
      /* succeed silently */
    });
    globalThis.fetch = mockFetch(async () =>
      repoApiResponse([{ name: "owner/fresh" }]),
    );

    const result = await listRepositoriesCached("my-org");
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe("owner/fresh");
    expect(setSpy).toHaveBeenCalledWith(
      "my-org",
      expect.arrayContaining([
        expect.objectContaining({ name: "owner/fresh" }),
      ]),
    );
  });

  test("does NOT crash when cache write throws (resilience)", async () => {
    getSpy.mockReturnValue(null);
    setSpy.mockImplementation(() => {
      // Simulate a read-only DB / corrupted SQLite write
      throw new Error("attempt to write a readonly database");
    });
    globalThis.fetch = mockFetch(async () =>
      repoApiResponse([{ name: "owner/primary-succeeded" }]),
    );

    // The API fetch succeeded, so the command should still receive the
    // data even though the cache write failed. No exception should escape.
    const result = await listRepositoriesCached("my-org");
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe("owner/primary-succeeded");
  });
});

describe("findRepositoryProjects", () => {
  useTestConfigDir("repo-projects-");
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    setAuthToken("test-token", 3600, "test-refresh");
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("returns the projects linked to the matching repository", async () => {
    const requested: URL[] = [];
    globalThis.fetch = mockFetch(async (input) => {
      requested.push(
        new URL(String(input instanceof Request ? input.url : input)),
      );
      return repoApiResponse([
        {
          name: "acme/web-extra",
          projects: [{ id: "9", slug: "other", source: "manual" }],
        },
        {
          name: "acme/web",
          projects: [
            { id: "1", slug: "web", source: "scm_onboarding" },
            { id: "2", slug: "web-legacy", source: "auto_name_match" },
          ],
        },
      ]);
    });

    const projects = await findRepositoryProjects("my-org", "acme/web");

    expect(projects.map((p) => p.slug)).toEqual(["web", "web-legacy"]);
    expect(requested[0]?.searchParams.getAll("expand")).toEqual(["projects"]);
  });

  test("returns no projects when the server does not expand them", async () => {
    globalThis.fetch = mockFetch(async () =>
      repoApiResponse([{ name: "acme/web" }]),
    );

    expect(await findRepositoryProjects("my-org", "acme/web")).toEqual([]);
  });
});

describe("hasTrustedRepositoryLink", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    setAuthToken("test-token", 3600, "test-refresh");
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test.each([
    { sources: [], trusted: false },
    { sources: ["auto_event", "auto_name_match"], trusted: false },
    { sources: ["auto_event", "cli"], trusted: true },
    { sources: ["manual"], trusted: true },
  ])("$sources: $trusted", async ({ sources, trusted }) => {
    globalThis.fetch = mockFetch(async () =>
      Response.json(sources.map((source) => ({ source }))),
    );

    expect(await hasTrustedRepositoryLink("my-org", "web")).toBe(trusted);
  });
});
