/**
 * Tests for the shared org-scoped list infrastructure.
 *
 * Covers: fetchOrgSafe, fetchAllOrgs, handleOrgAll, handleAutoDetect,
 * handleExplicitOrg, handleExplicitProject, handleProjectSearch,
 * dispatchOrgScopedList (with and without overrides, metadata-only config).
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

vi.mock("../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../src/lib/api-client.js";

vi.mock("../../src/lib/db/defaults.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/db/defaults.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as defaults from "../../src/lib/db/defaults.js";

vi.mock("../../src/lib/db/pagination.js");

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as paginationDb from "../../src/lib/db/pagination.js";

vi.mock("../../src/lib/db/regions.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/db/regions.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

import {
  ApiError,
  AuthError,
  ResolutionError,
  ValidationError,
} from "../../src/lib/errors.js";
import {
  dispatchOrgScopedList,
  fetchAllOrgs,
  fetchOrgSafe,
  handleExplicitOrg,
  handleExplicitProject,
  handleOrgAll,
  handleProjectSearch,
  isOrgListConfig,
  type ListCommandMeta,
  type ListResult,
  type OrgListConfig,
} from "../../src/lib/org-list.js";

vi.mock("../../src/lib/polling.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/polling.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as polling from "../../src/lib/polling.js";

vi.mock("../../src/lib/region.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/region.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as region from "../../src/lib/region.js";

vi.mock("../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../src/lib/resolve-target.js";
import { at } from "../helpers.js";

/**
 * Bypass the withProgress spinner in all tests — prevents real stderr
 * timers from piling up during full-suite runs and causing 5s timeouts.
 */
let withProgressSpy: MockInstance<(typeof polling)["withProgress"]>;
beforeEach(() => {
  withProgressSpy = vi
    .spyOn(polling, "withProgress")
    .mockImplementation((_opts, fn) =>
      fn(() => {
        /* no-op setMessage */
      }),
    );
});
afterEach(() => {
  withProgressSpy.mockRestore();
});

type FakeEntity = { id: string; name: string };
type FakeWithOrg = FakeEntity & { orgSlug: string };
type ListPaginated = NonNullable<
  OrgListConfig<FakeEntity, FakeWithOrg>["listPaginated"]
>;

function makeConfig(
  overrides?: Partial<OrgListConfig<FakeEntity, FakeWithOrg>>,
): OrgListConfig<FakeEntity, FakeWithOrg> {
  return {
    paginationKey: "test-list",
    entityPlural: "widgets",
    commandPrefix: () => "sentry widget list",
    listPaginated: vi.fn<ListPaginated>(() =>
      Promise.resolve({ data: [] as FakeEntity[] }),
    ),
    withOrg: (entity, orgSlug) => ({ ...entity, orgSlug }),
    displayTable: vi.fn(() => ""),
    ...overrides,
  };
}

const META_ONLY: ListCommandMeta = {
  paginationKey: "meta-list",
  entityPlural: "things",
  commandPrefix: () => "sentry thing list",
};

// ---------------------------------------------------------------------------
// isOrgListConfig
// ---------------------------------------------------------------------------

describe("isOrgListConfig", () => {
  test("returns true for full OrgListConfig", () => {
    expect(isOrgListConfig(makeConfig())).toBe(true);
  });

  test("returns false for ListCommandMeta only", () => {
    expect(isOrgListConfig(META_ONLY)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// fetchOrgSafe
// ---------------------------------------------------------------------------

describe("fetchOrgSafe", () => {
  test("returns entities with org context on success", async () => {
    const items: FakeEntity[] = [
      { id: "1", name: "A" },
      { id: "2", name: "B" },
    ];
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: items }),
      ),
    });
    const result = await fetchOrgSafe(config, "my-org", 10);

    expect(result).toEqual({
      items: [
        { id: "1", name: "A", orgSlug: "my-org" },
        { id: "2", name: "B", orgSlug: "my-org" },
      ],
      hasMore: false,
    });
  });

  test("fetches only what the limit needs", async () => {
    const listPaginated = vi.fn<ListPaginated>((_org, { perPage }) =>
      Promise.resolve({
        data: Array.from({ length: perPage }, (_, i) => ({
          id: String(i),
          name: `W${i}`,
        })),
        nextCursor: "0:100:0",
      }),
    );
    const config = makeConfig({ listPaginated });

    const result = await fetchOrgSafe(config, "my-org", 3);

    expect(listPaginated).toHaveBeenCalledTimes(1);
    expect(listPaginated).toHaveBeenCalledWith("my-org", {
      cursor: undefined,
      perPage: 3,
    });
    expect(result.items).toHaveLength(3);
    expect(result.hasMore).toBe(true);
  });

  test("follows pages when the limit exceeds one page", async () => {
    let page = 0;
    const listPaginated = vi.fn<ListPaginated>((_org, { cursor, perPage }) => {
      page += 1;
      return Promise.resolve({
        data: Array.from({ length: perPage }, (_, i) => ({
          id: `${cursor}-${i}`,
          name: "W",
        })),
        nextCursor: `${perPage}:${page}:0`,
      });
    });
    const result = await fetchOrgSafe(
      makeConfig({ listPaginated }),
      "my-org",
      150,
    );
    expect(result.items).toHaveLength(150);
  });

  test("returns nothing on non-auth error", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.reject(new Error("network")),
      ),
    });
    const result = await fetchOrgSafe(config, "my-org", 10);
    expect(result).toEqual({ items: [], hasMore: false });
  });

  test("rethrows AuthError", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.reject(new AuthError("not_authenticated")),
      ),
    });
    await expect(fetchOrgSafe(config, "my-org", 10)).rejects.toThrow(AuthError);
  });
});

// ---------------------------------------------------------------------------
// fetchAllOrgs
// ---------------------------------------------------------------------------

describe("fetchAllOrgs", () => {
  let listOrganizationsSpy: MockInstance<
    (typeof apiClient)["listOrganizations"]
  >;

  beforeEach(() => {
    listOrganizationsSpy = vi.spyOn(apiClient, "listOrganizations");
  });

  afterEach(() => {
    listOrganizationsSpy.mockRestore();
  });

  test("fetches entities from all accessible orgs", async () => {
    listOrganizationsSpy.mockResolvedValue([
      { id: "1", slug: "org-a", name: "Org A" },
      { id: "2", slug: "org-b", name: "Org B" },
    ]);

    const items: FakeEntity[] = [{ id: "1", name: "Widget" }];
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: items }),
      ),
    });

    const { items: result } = await fetchAllOrgs(config, 10);
    expect(result).toHaveLength(2);
    expect(at(result, 0).orgSlug).toBe("org-a");
    expect(at(result, 1).orgSlug).toBe("org-b");
  });

  test("skips orgs with non-auth errors", async () => {
    listOrganizationsSpy.mockResolvedValue([
      { id: "1", slug: "org-a", name: "Org A" },
      { id: "2", slug: "org-b", name: "Org B" },
    ]);

    let callCount = 0;
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() => {
        callCount += 1;
        if (callCount === 1) return Promise.reject(new Error("forbidden"));
        return Promise.resolve({ data: [{ id: "1", name: "Widget" }] });
      }),
    });

    const { items: result } = await fetchAllOrgs(config, 10);
    expect(result).toHaveLength(1);
    expect(at(result, 0).orgSlug).toBe("org-b");
  });

  test("rethrows AuthError from any org", async () => {
    listOrganizationsSpy.mockResolvedValue([
      { id: "1", slug: "org-a", name: "Org A" },
    ]);

    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.reject(new AuthError("not_authenticated")),
      ),
    });

    await expect(fetchAllOrgs(config, 10)).rejects.toThrow(AuthError);
  });
});

// ---------------------------------------------------------------------------
// handleOrgAll
// ---------------------------------------------------------------------------

describe("handleOrgAll", () => {
  const advancePaginationStateSpy = vi.mocked(
    paginationDb.advancePaginationState,
  );
  const hasPreviousPageSpy = vi.mocked(paginationDb.hasPreviousPage);

  beforeEach(() => {
    advancePaginationStateSpy.mockReturnValue(undefined);
    hasPreviousPageSpy.mockReturnValue(false);
  });

  afterEach(() => {
    advancePaginationStateSpy.mockReset();
    hasPreviousPageSpy.mockReset();
  });

  test("returns ListResult with hasMore=true and nextCursor", async () => {
    const items: FakeEntity[] = [{ id: "1", name: "A" }];
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: items, nextCursor: "next:123" }),
      ),
    });

    const result = await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 1, json: true },
      contextKey: "key",
      cursor: undefined,
      direction: "next",
    });

    expect(result.hasMore).toBe(true);
    // paginate() wraps the server cursor with the walk's page size.
    expect(result.nextCursor).toContain("next:123");
    expect(result.items).toHaveLength(1);
    expect(at(result.items, 0).orgSlug).toBe("my-org");
  });

  test("caps perPage at API_MAX_PER_PAGE when limit exceeds it", async () => {
    const listPaginated = vi.fn<ListPaginated>(() =>
      Promise.resolve({ data: [] as FakeEntity[] }),
    );
    const config = makeConfig({ listPaginated });

    await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 200, json: true },
      contextKey: "key",
      cursor: undefined,
      direction: "next",
    });

    expect(listPaginated).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({ perPage: 100 }),
    );
  });

  test("passes limit through as perPage when below API_MAX_PER_PAGE", async () => {
    const listPaginated = vi.fn<ListPaginated>(() =>
      Promise.resolve({ data: [] as FakeEntity[] }),
    );
    const config = makeConfig({ listPaginated });

    await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 25, json: true },
      contextKey: "key",
      cursor: undefined,
      direction: "next",
    });

    expect(listPaginated).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({ perPage: 25 }),
    );
  });

  test("returns ListResult with hasMore=false when no nextCursor", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({
          data: [{ id: "1", name: "A" }],
        }),
      ),
    });

    const result = await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 10, json: true },
      contextKey: "key",
      cursor: undefined,
      direction: "next",
    });

    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeNull();
    expect(result.items).toHaveLength(1);
  });

  test("returns hint with 'no entities found' when empty", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: [] as FakeEntity[] }),
      ),
    });

    const result = await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 10, json: false },
      contextKey: "key",
      cursor: undefined,
      direction: "next",
    });

    expect(result.items).toHaveLength(0);
    expect(result.hint).toContain("No widgets found in organization 'my-org'.");
  });

  test("returns hint with next page info when more available", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: [{ id: "1", name: "A" }], nextCursor: "x" }),
      ),
    });

    const result = await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 10, json: false },
      contextKey: "key",
      cursor: undefined,
      direction: "next",
    });

    expect(result.header).toContain("more available");
    expect(result.header).toContain("sentry widget list my-org/ -c next");
  });

  test("calls advancePaginationState when nextCursor present", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({
          data: [{ id: "1", name: "A" }],
          nextCursor: "cursor:abc",
        }),
      ),
    });

    await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 10, json: false },
      contextKey: "ctx",
      cursor: undefined,
      direction: "next",
    });

    expect(advancePaginationStateSpy).toHaveBeenCalledWith(
      "test-list",
      "ctx",
      "next",
      expect.stringContaining("cursor:abc"),
    );
  });

  test("calls advancePaginationState with undefined when no nextCursor", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({
          data: [{ id: "1", name: "A" }],
        }),
      ),
    });

    await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 10, json: false },
      contextKey: "ctx",
      cursor: undefined,
      direction: "next",
    });

    expect(advancePaginationStateSpy).toHaveBeenCalledWith(
      "test-list",
      "ctx",
      "next",
      undefined,
    );
  });

  test("auto-paginates when limit exceeds API_MAX_PER_PAGE and never requests a larger page", async () => {
    const listPaginated = vi.fn<ListPaginated>((_org, opts) => {
      expect(opts.perPage).toBeLessThanOrEqual(100);
      // OffsetPaginator cursors: <per_page>:<page>:<is_prev>.
      const [size = 0, page = 0] = (opts.cursor ?? "0:0:0")
        .split(":")
        .map(Number);
      const offset = size * page;
      const data = Array.from({ length: opts.perPage }, (_, i) => ({
        id: String(offset + i),
        name: `W${offset + i}`,
      }));
      return Promise.resolve({
        data,
        nextCursor: `${opts.perPage}:${offset / opts.perPage + 1}:0`,
      });
    });
    const config = makeConfig({ listPaginated });

    const result = await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 250, json: true },
      contextKey: "key",
      cursor: undefined,
      direction: "next",
    });

    expect(result.items).toHaveLength(250);
    // The fewest requests, split evenly instead of overfetching on the last
    // one; the cursor carries the page size because team and repo lists use
    // page-number cursors.
    expect(listPaginated.mock.calls.map((call) => call[1].perPage)).toEqual([
      84, 84, 84,
    ]);
    // The mock always returns a nextCursor, so hasMore is true and
    // the cursor points to the first item beyond the fetched 250.
    expect(result.hasMore).toBe(true);

    // `-c next` with another --limit keeps the walk's page size and refetches
    // the third page, skipping the 82 rows already returned.
    listPaginated.mockClear();
    const next = await handleOrgAll({
      config,
      org: "my-org",
      flags: { limit: 30, json: true },
      contextKey: "key",
      cursor: result.nextCursor ?? undefined,
      direction: "next",
    });
    expect(next.items.map((item) => item.id)).toEqual(
      Array.from({ length: 30 }, (_, i) => String(250 + i)),
    );
    expect(listPaginated.mock.calls.map((call) => call[1])).toEqual([
      { cursor: "84:2:0", perPage: 84 },
      { cursor: "84:3:0", perPage: 84 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// handleExplicitOrg
// ---------------------------------------------------------------------------

describe("handleExplicitOrg", () => {
  test("returns items with org context", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: [{ id: "1", name: "A" }] }),
      ),
    });

    const result = await handleExplicitOrg({
      config,
      org: "my-org",
      flags: { limit: 10, json: true },
    });

    expect(result.items).toHaveLength(1);
    expect(at(result.items, 0).orgSlug).toBe("my-org");
  });

  test("includes org-scoped note in header when noteOrgScoped=true", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: [{ id: "1", name: "A" }] }),
      ),
    });

    const result = await handleExplicitOrg({
      config,
      org: "my-org",
      flags: { limit: 10, json: false },
      noteOrgScoped: true,
    });

    expect(result.header).toContain("widgets are org-scoped");
    expect(result.header).toContain("my-org");
  });

  test("does not include org-scoped note when noteOrgScoped=false (default)", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: [{ id: "1", name: "A" }] }),
      ),
    });

    const result = await handleExplicitOrg({
      config,
      org: "my-org",
      flags: { limit: 10, json: false },
    });

    expect(result.header ?? "").not.toContain("org-scoped");
  });

  test("header includes org-scoped note even in JSON mode (rendering decision is caller's)", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: [{ id: "1", name: "A" }] }),
      ),
    });

    const result = await handleExplicitOrg({
      config,
      org: "my-org",
      flags: { limit: 10, json: true },
      noteOrgScoped: true,
    });

    // Header is always populated; caller suppresses it in JSON mode
    expect(result.items).toHaveLength(1);
    expect(result.header).toContain("org-scoped");
  });
});

// ---------------------------------------------------------------------------
// handleExplicitProject
// ---------------------------------------------------------------------------

describe("handleExplicitProject", () => {
  test("fetches and returns project-scoped entities", async () => {
    const listForProject = vi.fn(() =>
      Promise.resolve([{ id: "1", name: "Team A" }]),
    );
    const config = makeConfig({ listForProject });

    const result = await handleExplicitProject({
      config,
      org: "my-org",
      project: "my-proj",
      flags: { limit: 10, json: true },
    });

    expect(listForProject).toHaveBeenCalledWith("my-org", "my-proj");
    expect(result.items).toHaveLength(1);
    expect(at(result.items, 0).orgSlug).toBe("my-org");
  });

  test("throws when listForProject is not defined on config", async () => {
    const config = makeConfig(); // no listForProject

    await expect(
      handleExplicitProject({
        config,
        org: "my-org",
        project: "my-proj",
        flags: { limit: 10, json: false },
      }),
    ).rejects.toThrow("listForProject is not defined");
  });

  test("returns hint with 'no entities found' when project has none", async () => {
    const config = makeConfig({
      listForProject: vi.fn(() => Promise.resolve([])),
    });

    const result = await handleExplicitProject({
      config,
      org: "my-org",
      project: "my-proj",
      flags: { limit: 10, json: false },
    });

    expect(result.items).toHaveLength(0);
    expect(result.hint).toContain("No widgets found");
    expect(result.hint).toContain("my-org/my-proj");
  });
});

// ---------------------------------------------------------------------------
// handleProjectSearch
// ---------------------------------------------------------------------------

describe("handleProjectSearch", () => {
  let findProjectsBySlugSpy: MockInstance<
    (typeof apiClient)["findProjectsBySlug"]
  >;

  beforeEach(() => {
    findProjectsBySlugSpy = vi.spyOn(apiClient, "findProjectsBySlug");
  });

  afterEach(() => {
    findProjectsBySlugSpy.mockRestore();
  });

  test("throws ResolutionError when no project found", async () => {
    findProjectsBySlugSpy.mockResolvedValue({ projects: [], orgs: [] });
    const config = makeConfig();

    await expect(
      handleProjectSearch(config, "no-such-project", {
        flags: { limit: 10, json: false },
      }),
    ).rejects.toThrow(ResolutionError);
  });

  test("returns empty items when no project found with --json", async () => {
    findProjectsBySlugSpy.mockResolvedValue({ projects: [], orgs: [] });
    const config = makeConfig();

    const result = await handleProjectSearch(config, "no-such-project", {
      flags: { limit: 10, json: true },
    });

    expect(result.items).toEqual([]);
  });

  test("with listForProject: fetches project-scoped entities", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { orgSlug: "org-a", slug: "my-proj", id: "1", name: "My Project" },
      ],
      orgs: [],
    });
    const listForProject = vi.fn(() =>
      Promise.resolve([{ id: "1", name: "Team A" }]),
    );
    const config = makeConfig({ listForProject });

    const result = await handleProjectSearch(config, "my-proj", {
      flags: { limit: 10, json: true },
    });

    expect(listForProject).toHaveBeenCalledWith("org-a", "my-proj");
    expect(at(result.items, 0).orgSlug).toBe("org-a");
  });

  test("reuses fuzzy project data without a second slug search", async () => {
    const listForProject = vi.fn(() => Promise.resolve([]));
    const config = makeConfig({ listForProject });

    const result = await handleProjectSearch(config, "app-front", {
      flags: { limit: 10, json: false },
      projectSearchResolution: {
        kind: "fuzzy-project",
        org: "org-a",
        project: "app-frontend",
        projectData: {
          id: "1",
          slug: "app-frontend",
          name: "App Frontend",
          orgSlug: "org-a",
        },
        displaySlug: "app-front",
        scopedOrg: undefined,
      },
    });

    expect(findProjectsBySlugSpy).not.toHaveBeenCalled();
    expect(listForProject).toHaveBeenCalledWith("org-a", "app-frontend");
    expect(result.hint).toContain("app-frontend");
  });

  test("without listForProject: fetches from parent org (entity is org-scoped)", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { orgSlug: "org-a", slug: "my-proj", id: "1", name: "My Project" },
      ],
      orgs: [],
    });
    const listPaginated = vi.fn<ListPaginated>(() =>
      Promise.resolve({ data: [{ id: "1", name: "Repo A" }] }),
    );
    const config = makeConfig({ listPaginated });

    const result = await handleProjectSearch(config, "my-proj", {
      flags: { limit: 10, json: true },
    });

    expect(listPaginated).toHaveBeenCalledWith("org-a", expect.anything());
    expect(at(result.items, 0).orgSlug).toBe("org-a");
  });

  test("deduplicates orgs when multiple projects share one org", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { orgSlug: "org-a", slug: "proj-1", id: "1", name: "Proj 1" },
        { orgSlug: "org-a", slug: "proj-2", id: "2", name: "Proj 2" },
      ],
      orgs: [],
    });
    const listPaginated = vi.fn<ListPaginated>(() =>
      Promise.resolve({ data: [{ id: "1", name: "Repo A" }] }),
    );
    const config = makeConfig({ listPaginated });

    await handleProjectSearch(config, "proj", {
      flags: { limit: 10, json: true },
    });

    // org-a should only be fetched once
    expect(listPaginated).toHaveBeenCalledTimes(1);
  });

  test("calls orgAllFallback when slug matches an org and fallback provided", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [],
      orgs: [{ id: "1", slug: "acme-corp", name: "Acme Corp" }],
    });
    const config = makeConfig();
    const fallback = vi.fn(() =>
      Promise.resolve({ items: [] } as ListResult<FakeWithOrg>),
    );

    await handleProjectSearch(config, "acme-corp", {
      flags: { limit: 10, json: false },
      orgAllFallback: fallback,
    });

    expect(fallback).toHaveBeenCalledWith("acme-corp");
  });

  test("throws ResolutionError when slug matches an org but no fallback", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [],
      orgs: [{ id: "2", slug: "acme-corp", name: "Acme Corp" }],
    });
    const config = makeConfig();

    await expect(
      handleProjectSearch(config, "acme-corp", {
        flags: { limit: 10, json: false },
      }),
    ).rejects.toThrow(ResolutionError);
  });

  test("says more are available instead of a total it doesn't know", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { orgSlug: "org-a", slug: "my-proj", id: "1", name: "My Project" },
      ],
      orgs: [],
    });
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({
          data: [{ id: "1", name: "Widget" }],
          nextCursor: "0:1:0",
        }),
      ),
    });

    const result = await handleProjectSearch(config, "my-proj", {
      flags: { limit: 1, json: false },
    });

    expect(result.hint).toBe(
      "Showing 1 widgets (more available). Use --limit to show more.",
    );
  });

  test("includes multi-org note in hint when project found in multiple orgs", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { orgSlug: "org-a", slug: "my-proj", id: "1", name: "My Project" },
        { orgSlug: "org-b", slug: "my-proj", id: "2", name: "My Project" },
      ],
      orgs: [],
    });
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: [{ id: "1", name: "Widget" }] }),
      ),
    });

    const result = await handleProjectSearch(config, "my-proj", {
      flags: { limit: 10, json: false },
    });

    expect(result.hint).toContain("2 organizations");
  });

  test("scopes matches to the explicit org, ignoring a same-slug project in another org", async () => {
    // findProjectsBySlug fans out across orgs and finds the slug in BOTH
    // org-a (the requested scope) and org-b. With an explicit org the result
    // must only fetch from org-a — never leak org-b.
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { orgSlug: "org-b", slug: "my-proj", id: "2", name: "My Project" },
        { orgSlug: "org-a", slug: "my-proj", id: "1", name: "My Project" },
      ],
      orgs: [
        { id: "3", slug: "org-a", name: "Org A" },
        { id: "4", slug: "org-b", name: "Org B" },
      ],
    });
    const listPaginated = vi.fn<ListPaginated>(() =>
      Promise.resolve({ data: [{ id: "1", name: "Widget" }] }),
    );
    const config = makeConfig({ listPaginated });

    const result = await handleProjectSearch(config, "my-proj", {
      flags: { limit: 10, json: false },
      org: "org-a",
    });

    expect(listPaginated).toHaveBeenCalledTimes(1);
    expect(listPaginated).toHaveBeenCalledWith("org-a", expect.anything());
    expect(result.items.every((i) => i.orgSlug === "org-a")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// dispatchOrgScopedList — cursor validation and handler map pattern
// ---------------------------------------------------------------------------

describe("dispatchOrgScopedList", () => {
  let getDefaultOrganizationSpy: MockInstance<
    (typeof defaults)["getDefaultOrganization"]
  >;
  let resolveAllTargetsSpy: MockInstance<
    (typeof resolveTarget)["resolveAllTargets"]
  >;
  let advancePaginationStateSpy: MockInstance<
    (typeof paginationDb)["advancePaginationState"]
  >;
  let hasPreviousPageSpy: MockInstance<
    (typeof paginationDb)["hasPreviousPage"]
  >;
  let resolveCursorSpy: MockInstance<(typeof paginationDb)["resolveCursor"]>;
  let resolveEffectiveOrgSpy: MockInstance<
    (typeof region)["resolveEffectiveOrg"]
  >;

  beforeEach(() => {
    getDefaultOrganizationSpy = vi.spyOn(defaults, "getDefaultOrganization");
    resolveAllTargetsSpy = vi.spyOn(resolveTarget, "resolveAllTargets");
    advancePaginationStateSpy = vi
      .spyOn(paginationDb, "advancePaginationState")
      .mockReturnValue(undefined);
    hasPreviousPageSpy = vi
      .spyOn(paginationDb, "hasPreviousPage")
      .mockReturnValue(false);
    resolveCursorSpy = vi.spyOn(paginationDb, "resolveCursor").mockReturnValue({
      cursor: undefined,
      direction: "next" as const,
    });
    // Prevent resolveEffectiveOrg from making real HTTP calls during
    // full-suite runs where earlier tests may leave auth state behind.
    resolveEffectiveOrgSpy = vi
      .spyOn(region, "resolveEffectiveOrg")
      .mockImplementation((org: string) => Promise.resolve(org));

    getDefaultOrganizationSpy.mockReturnValue(null);
    resolveAllTargetsSpy.mockResolvedValue({ targets: [] });
  });

  afterEach(() => {
    getDefaultOrganizationSpy.mockRestore();
    resolveAllTargetsSpy.mockRestore();
    advancePaginationStateSpy.mockRestore();
    hasPreviousPageSpy.mockRestore();
    resolveCursorSpy.mockRestore();
    resolveEffectiveOrgSpy.mockRestore();
  });

  test("throws ValidationError when --cursor used outside org-all mode", async () => {
    const config = makeConfig();

    await expect(
      dispatchOrgScopedList({
        config,
        cwd: "/tmp",
        flags: { limit: 10, json: false, cursor: "some-cursor" },
        parsed: { type: "explicit", org: "my-org", project: "my-proj" },
      }),
    ).rejects.toThrow(ValidationError);
  });

  test("error message includes entity plural name", async () => {
    const config = makeConfig();

    try {
      await dispatchOrgScopedList({
        config,
        cwd: "/tmp",
        flags: { limit: 10, json: false, cursor: "x" },
        parsed: { type: "auto-detect" },
      });
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).message).toContain("<org>/");
    }
  });

  test("delegates to handleOrgAll for org-all mode and returns ListResult", async () => {
    const items: FakeEntity[] = [{ id: "1", name: "A" }];
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: items }),
      ),
    });

    const result = await dispatchOrgScopedList({
      config,
      cwd: "/tmp",
      flags: { limit: 10, json: true },
      parsed: { type: "org-all", org: "my-org" },
    });

    expect(result.hasMore).toBe(false);
    expect(result.items).toHaveLength(1);
  });

  test("explicit mode uses listForProject when available", async () => {
    const listForProject = vi.fn(() =>
      Promise.resolve([{ id: "1", name: "T" }]),
    );
    const config = makeConfig({ listForProject });

    const result = await dispatchOrgScopedList({
      config,
      cwd: "/tmp",
      flags: { limit: 10, json: true },
      parsed: { type: "explicit", org: "my-org", project: "my-proj" },
    });

    expect(listForProject).toHaveBeenCalledWith("my-org", "my-proj");
    expect(result.items).toHaveLength(1);
    expect(result.items[0].orgSlug).toBe("my-org");
  });

  test("explicit mode falls back to org-scoped with note when no listForProject", async () => {
    const listPaginated = vi.fn<ListPaginated>(() =>
      Promise.resolve({ data: [{ id: "1", name: "R" }] }),
    );
    const config = makeConfig({ listPaginated }); // no listForProject

    const result = await dispatchOrgScopedList({
      config,
      cwd: "/tmp",
      flags: { limit: 10, json: false },
      parsed: { type: "explicit", org: "my-org", project: "my-proj" },
    });

    expect(listPaginated).toHaveBeenCalledWith("my-org", expect.anything());
    expect(result.header).toContain("org-scoped");
  });

  test("override replaces default handler for that mode", async () => {
    const config = makeConfig();
    const overrideCalled = vi.fn(() =>
      Promise.resolve({ items: [] } as ListResult<FakeWithOrg>),
    );

    await dispatchOrgScopedList({
      config,
      cwd: "/tmp",
      flags: { limit: 10, json: false },
      parsed: { type: "auto-detect" },
      overrides: {
        "auto-detect": overrideCalled,
      },
    });

    expect(overrideCalled).toHaveBeenCalledTimes(1);
  });

  test("override does not affect other modes", async () => {
    const items: FakeEntity[] = [{ id: "1", name: "A" }];
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: items }),
      ),
    });
    const autoDetectOverride = vi.fn(() =>
      Promise.resolve({ items: [] } as ListResult<FakeWithOrg>),
    );

    const result = await dispatchOrgScopedList({
      config,
      cwd: "/tmp",
      flags: { limit: 10, json: true },
      parsed: { type: "org-all", org: "my-org" },
      overrides: {
        "auto-detect": autoDetectOverride, // overrides auto-detect, not org-all
      },
    });

    // org-all default handler ran, not the auto-detect override
    expect(autoDetectOverride).not.toHaveBeenCalled();
    expect(result.hasMore).toBe(false);
  });

  test("metadata-only config with full overrides dispatches correctly", async () => {
    const handler = vi.fn(() =>
      Promise.resolve({ items: [] } as ListResult<unknown>),
    );

    await dispatchOrgScopedList({
      config: META_ONLY,
      cwd: "/tmp",
      flags: { limit: 10, json: false },
      parsed: { type: "explicit", org: "my-org", project: "my-proj" },
      overrides: {
        "auto-detect": handler,
        explicit: handler,
        "project-search": handler,
        "org-all": handler,
      },
    });

    expect(handler).toHaveBeenCalledTimes(1);
  });

  test("metadata-only config without override for invoked mode throws", async () => {
    await expect(
      dispatchOrgScopedList({
        config: META_ONLY,
        cwd: "/tmp",
        flags: { limit: 10, json: false },
        parsed: { type: "auto-detect" },
        overrides: {
          // missing auto-detect override — should throw
          explicit: vi.fn(() =>
            Promise.resolve({ items: [] } as ListResult<unknown>),
          ),
        },
      }),
    ).rejects.toThrow("No handler for 'auto-detect' mode");
  });

  // -------------------------------------------------------------------------
  // Project-search pre-check
  // -------------------------------------------------------------------------

  describe("project-search pre-check", () => {
    const findProjectsBySlugMock = vi.mocked(apiClient.findProjectsBySlug);

    beforeEach(() => {
      findProjectsBySlugMock.mockReset();
    });

    afterEach(() => {
      findProjectsBySlugMock.mockReset();
    });

    test("redirects to org-all when no project matches an organization slug", async () => {
      findProjectsBySlugMock.mockResolvedValue({
        projects: [],
        orgs: [{ slug: "acme-corp", id: "1", name: "Acme Corp" }],
      });

      const items: FakeEntity[] = [{ id: "1", name: "Widget A" }];
      const config = makeConfig({
        listPaginated: vi.fn<ListPaginated>(() =>
          Promise.resolve({ data: items }),
        ),
      });

      const result = await dispatchOrgScopedList({
        config,
        cwd: "/tmp",
        flags: { limit: 10, json: true },
        parsed: { type: "project-search", projectSlug: "acme-corp" },
      });

      expect(config.listPaginated).toHaveBeenCalled();
      expect(result.items).toHaveLength(1);
      expect(result.items[0].orgSlug).toBe("acme-corp");
      expect(findProjectsBySlugMock).toHaveBeenCalledTimes(1);
    });

    test("keeps the project when an organization has the same slug", async () => {
      findProjectsBySlugMock.mockResolvedValue({
        projects: [
          {
            id: "9",
            slug: "acme-corp",
            name: "Acme Project",
            orgSlug: "other-org",
          },
        ],
        orgs: [
          { slug: "acme-corp", id: "1", name: "Acme Corp" },
          { slug: "other-org", id: "2", name: "Other Org" },
        ],
      });

      const projectHandler = vi.fn(() =>
        Promise.resolve({ items: [] } as ListResult<FakeWithOrg>),
      );
      const orgHandler = vi.fn(() =>
        Promise.resolve({ items: [] } as ListResult<FakeWithOrg>),
      );

      await dispatchOrgScopedList({
        config: META_ONLY,
        cwd: "/tmp",
        flags: { limit: 10, json: false },
        parsed: { type: "project-search", projectSlug: "acme-corp" },
        overrides: {
          "auto-detect": projectHandler,
          explicit: projectHandler,
          "project-search": projectHandler,
          "org-all": orgHandler,
        },
      });

      expect(projectHandler).toHaveBeenCalledTimes(1);
      expect(orgHandler).not.toHaveBeenCalled();
      expect(findProjectsBySlugMock).toHaveBeenCalledTimes(1);
      expect(projectHandler).toHaveBeenCalledWith(
        expect.objectContaining({
          projectSearchResolution: expect.objectContaining({
            kind: "projects",
            projects: [
              expect.objectContaining({
                slug: "acme-corp",
                orgSlug: "other-org",
              }),
            ],
          }),
        }),
      );
    });

    test("rejects an invalid cursor before fuzzy project fan-out", async () => {
      findProjectsBySlugMock.mockResolvedValue({
        projects: [],
        orgs: [{ slug: "acme", id: "1", name: "Acme" }],
      });
      const listProjectsMock = vi.mocked(apiClient.listProjects);
      listProjectsMock.mockClear();

      await expect(
        dispatchOrgScopedList({
          config: makeConfig(),
          cwd: "/tmp",
          flags: { limit: 10, json: false, cursor: "next" },
          parsed: { type: "project-search", projectSlug: "missing" },
        }),
      ).rejects.toThrow(ValidationError);

      expect(findProjectsBySlugMock).toHaveBeenCalledTimes(1);
      expect(listProjectsMock).not.toHaveBeenCalled();
    });

    test("falls through when the slug matches neither a project nor an organization", async () => {
      findProjectsBySlugMock.mockResolvedValue({
        projects: [],
        orgs: [{ slug: "other-org", id: "2", name: "Other Org" }],
      });

      const handler = vi.fn(() =>
        Promise.resolve({ items: [] } as ListResult<FakeWithOrg>),
      );

      await dispatchOrgScopedList({
        config: META_ONLY,
        cwd: "/tmp",
        flags: { limit: 10, json: false },
        parsed: { type: "project-search", projectSlug: "acme-corp" },
        overrides: {
          "auto-detect": handler,
          explicit: handler,
          "project-search": handler,
          "org-all": handler,
        },
      });

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(
        expect.objectContaining({
          parsed: expect.objectContaining({ type: "project-search" }),
        }),
      );
    });
  });
});

// ---------------------------------------------------------------------------
// dispatchOrgScopedList — name filter
// ---------------------------------------------------------------------------

describe("dispatchOrgScopedList name filter", () => {
  const WIDGETS: FakeEntity[] = [
    { id: "1", name: "web-frontend" },
    { id: "2", name: "api" },
    { id: "3", name: "web-backend" },
  ];
  let resolveEffectiveOrgSpy: MockInstance<
    (typeof region)["resolveEffectiveOrg"]
  >;

  beforeEach(() => {
    resolveEffectiveOrgSpy = vi
      .spyOn(region, "resolveEffectiveOrg")
      .mockImplementation((org: string) => Promise.resolve(org));
  });

  afterEach(() => {
    resolveEffectiveOrgSpy.mockRestore();
  });

  function filterConfig() {
    return makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.resolve({ data: WIDGETS }),
      ),
      namesOf: (widget) => [widget.name],
    });
  }

  test("org-all fetches every widget, then filters", async () => {
    const config = filterConfig();
    const result = await dispatchOrgScopedList({
      config,
      cwd: "/tmp",
      flags: { limit: 10, json: true },
      parsed: { type: "org-all", org: "my-org" },
      filter: "web-*",
    });

    expect(result.items.map((w: FakeWithOrg) => w.name)).toEqual([
      "web-frontend",
      "web-backend",
    ]);
    expect(config.listPaginated).toHaveBeenCalledWith("my-org", {
      cursor: undefined,
      perPage: 100,
    });
    // The paginated `<org>/` tip would drop the filter.
    expect(result.hint ?? "").not.toContain("paginated");
  });

  test("auto-detect keeps the filter in the <org>/ tip", async () => {
    const defaultOrgSpy = vi
      .spyOn(defaults, "getDefaultOrganization")
      .mockReturnValue("my-org");
    try {
      const result = await dispatchOrgScopedList({
        config: filterConfig(),
        cwd: "/tmp",
        flags: { limit: 10, json: true },
        parsed: { type: "auto-detect" },
        filter: "web-*",
      });

      expect(result.items.map((w: FakeWithOrg) => w.name)).toEqual([
        "web-frontend",
        "web-backend",
      ]);
      expect(result.hint).toContain("sentry widget list <org>/web-*'");
    } finally {
      defaultOrgSpy.mockRestore();
    }
  });

  test("walks every page, so matches past the first page are kept", async () => {
    const listPaginated = vi.fn<ListPaginated>((_org, opts) =>
      Promise.resolve(
        opts.cursor
          ? { data: [{ id: "9", name: "web-late" }] }
          : { data: WIDGETS, nextCursor: "page-2" },
      ),
    );
    const result = await dispatchOrgScopedList({
      config: makeConfig({ listPaginated, namesOf: (w) => [w.name] }),
      cwd: "/tmp",
      flags: { limit: 10, json: true },
      parsed: { type: "org-all", org: "my-org" },
      filter: "web-*",
    });

    expect(result.items.map((w: FakeWithOrg) => w.name)).toEqual([
      "web-frontend",
      "web-backend",
      "web-late",
    ]);
    expect(listPaginated).toHaveBeenCalledTimes(2);
  });

  test("API errors propagate instead of reading as no matches", async () => {
    const config = makeConfig({
      listPaginated: vi.fn<ListPaginated>(() =>
        Promise.reject(new ApiError("Organization not found", 404)),
      ),
      namesOf: (widget) => [widget.name],
    });
    await expect(
      dispatchOrgScopedList({
        config,
        cwd: "/tmp",
        flags: { limit: 10, json: true },
        parsed: { type: "org-all", org: "missing-org" },
        filter: "web-*",
      }),
    ).rejects.toThrow(ApiError);
  });

  test("plain text is fuzzy and --limit applies to the matches", async () => {
    const result = await dispatchOrgScopedList({
      config: filterConfig(),
      cwd: "/tmp",
      flags: { limit: 1, json: true },
      parsed: { type: "org-all", org: "my-org" },
      filter: "web-backnd",
    });

    expect(result.items.map((w: FakeWithOrg) => w.name)).toEqual([
      "web-backend",
    ]);
  });

  test("an empty result names the filter", async () => {
    const result = await dispatchOrgScopedList({
      config: filterConfig(),
      cwd: "/tmp",
      flags: { limit: 10, json: false },
      parsed: { type: "org-all", org: "my-org" },
      filter: "nope-*",
    });

    expect(result.items).toEqual([]);
    expect(result.hint).toBe(
      "No widgets matching 'nope-*' found in organization 'my-org'.",
    );
  });

  test("filters project-scoped listings too", async () => {
    const listForProject = vi.fn(() => Promise.resolve(WIDGETS));
    const config = makeConfig({
      listForProject,
      namesOf: (widget) => [widget.name],
    });
    const result = await dispatchOrgScopedList({
      config,
      cwd: "/tmp",
      flags: { limit: 10, json: true },
      parsed: { type: "explicit", org: "my-org", project: "proj" },
      filter: "api",
    });

    expect(result.items.map((w: FakeWithOrg) => w.name)).toEqual(["api"]);
    expect(listForProject).toHaveBeenCalledWith("my-org", "proj");
  });

  test("ranks matches merged across projects before --limit", async () => {
    // The same project slug in two orgs: org-a only has a contains match,
    // org-b has the exact one, which must win the single slot.
    const findSpy = vi
      .spyOn(apiClient, "findProjectsBySlug")
      .mockResolvedValue({
        projects: [
          { orgSlug: "org-a", slug: "my-proj", id: "1", name: "My Project" },
          { orgSlug: "org-b", slug: "my-proj", id: "2", name: "My Project" },
        ],
        orgs: [],
      });
    try {
      const teams: Record<string, FakeEntity[]> = {
        "org-a": [{ id: "1", name: "backend-old" }],
        "org-b": [{ id: "2", name: "backend" }],
      };
      const config = makeConfig({
        listForProject: (org: string) => Promise.resolve(teams[org] ?? []),
        namesOf: (team) => [team.name],
      });
      const result = await dispatchOrgScopedList({
        config,
        cwd: "/tmp",
        flags: { limit: 1, json: true },
        parsed: { type: "project-search", projectSlug: "my-proj" },
        filter: "backend",
      });

      expect(result.items.map((t: FakeWithOrg) => [t.orgSlug, t.name])).toEqual(
        [["org-b", "backend"]],
      );
    } finally {
      findSpy.mockRestore();
    }
  });

  test("rejects --cursor with a filter", async () => {
    await expect(
      dispatchOrgScopedList({
        config: filterConfig(),
        cwd: "/tmp",
        flags: { limit: 10, json: false, cursor: "next" },
        parsed: { type: "org-all", org: "my-org" },
        filter: "web-*",
      }),
    ).rejects.toThrow(/name filter/);
  });

  test("overrides receive the filter as ctx.filter", async () => {
    const orgAll = vi.fn(() => Promise.resolve({ items: [] }));
    await dispatchOrgScopedList({
      config: META_ONLY,
      cwd: "/tmp",
      flags: { limit: 10, json: true },
      parsed: { type: "org-all", org: "my-org" },
      filter: " web-* ",
      overrides: { "org-all": orgAll },
    });

    expect(orgAll).toHaveBeenCalledWith(
      expect.objectContaining({ filter: "web-*" }),
    );
  });
});
