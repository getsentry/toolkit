/**
 * Team List Command Tests
 *
 * Tests for the team list command in src/commands/team/list.ts.
 * Covers all four target modes (auto-detect, explicit, project-search, org-all)
 * plus cursor pagination, --cursor next/prev, and error paths.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { listCommand } from "../../../src/commands/team/list.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as apiClient from "../../../src/lib/api-client.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";

vi.mock("../../../src/lib/db/pagination.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/db/pagination.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as paginationDb from "../../../src/lib/db/pagination.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import { ApiError, ValidationError } from "../../../src/lib/errors.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { SentryTeam } from "../../../src/types/sentry.js";
import { loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

// Sample test data
const sampleTeams: SentryTeam[] = [
  {
    id: "100",
    slug: "backend",
    name: "Backend Team",
    memberCount: 8,
    isMember: true,
    teamRole: null,
    dateCreated: "2024-01-10T09:00:00Z",
  },
  {
    id: "101",
    slug: "frontend",
    name: "Frontend Team",
    memberCount: 5,
    isMember: false,
    teamRole: null,
    dateCreated: "2024-02-15T14:00:00Z",
  },
];

function createMockContext(cwd = "/tmp") {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  const stderrWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite, isTTY: true },
      stderr: { write: stderrWrite },
      cwd,
    },
    stdoutWrite,
    stderrWrite,
  };
}

describe("listCommand.func — project-search (bare slug)", () => {
  const listProjectTeamsSpy = vi.mocked(apiClient.listProjectTeams);
  const findProjectsBySlugSpy = vi.mocked(apiClient.findProjectsBySlug);

  afterEach(() => {
    listProjectTeamsSpy.mockReset();
    findProjectsBySlugSpy.mockReset();
  });

  test("outputs JSON array when --json flag is set", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        {
          id: "1",
          slug: "test-org-proj",
          name: "test-org-proj",
          orgSlug: "test-org",
        },
      ],
      orgs: [],
    });
    listProjectTeamsSpy.mockResolvedValue(sampleTeams);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, "test-org-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].slug).toBe("backend");
    expect(parsed[1].slug).toBe("frontend");
  });

  test("outputs empty JSON array when no teams found with --json", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        {
          id: "1",
          slug: "test-org-proj",
          name: "test-org-proj",
          orgSlug: "test-org",
        },
      ],
      orgs: [],
    });
    listProjectTeamsSpy.mockResolvedValue([]);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, "test-org-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(JSON.parse(output)).toEqual([]);
  });

  test("writes 'No teams found' when empty without --json", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        {
          id: "1",
          slug: "test-org-proj",
          name: "test-org-proj",
          orgSlug: "test-org",
        },
      ],
      orgs: [],
    });
    listProjectTeamsSpy.mockResolvedValue([]);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "test-org-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No teams found");
  });

  test("writes header and rows for human output", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        {
          id: "1",
          slug: "test-org-proj",
          name: "test-org-proj",
          orgSlug: "test-org",
        },
      ],
      orgs: [],
    });
    listProjectTeamsSpy.mockResolvedValue(sampleTeams);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "test-org-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("ORG");
    expect(output).toContain("SLUG");
    expect(output).toContain("NAME");
    expect(output).toContain("MEMBERS");
    expect(output).toContain("backend");
    expect(output).toContain("Backend Team");
    expect(output).toContain("8");
    expect(output).toContain("frontend");
    expect(output).toContain("Frontend Team");
    expect(output).toContain("5");
  });

  test("shows count when results exceed limit", async () => {
    const manyTeams = Array.from({ length: 10 }, (_, i) => ({
      ...sampleTeams[0],
      id: String(i),
      slug: `team-${i}`,
      name: `Team ${i}`,
    }));
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        {
          id: "1",
          slug: "test-org-proj",
          name: "test-org-proj",
          orgSlug: "test-org",
        },
      ],
      orgs: [],
    });
    listProjectTeamsSpy.mockResolvedValue(manyTeams);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 5, json: false }, "test-org-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Showing 5 of 10 teams");
  });

  test("shows all teams when count is under limit", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        {
          id: "1",
          slug: "test-org-proj",
          name: "test-org-proj",
          orgSlug: "test-org",
        },
      ],
      orgs: [],
    });
    listProjectTeamsSpy.mockResolvedValue(sampleTeams);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "test-org-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Showing 2 teams");
  });

  test("outputs empty JSON array when project not found", async () => {
    findProjectsBySlugSpy.mockResolvedValue({ projects: [], orgs: [] });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, "unknown-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(JSON.parse(output)).toEqual([]);
  });
});

describe("listCommand.func — explicit org/project", () => {
  const listProjectTeamsSpy = vi.mocked(apiClient.listProjectTeams);
  const listTeamsPaginatedSpy = vi.mocked(apiClient.listTeamsPaginated);

  beforeEach(async () => {
    setOrgRegion("my-org", DEFAULT_SENTRY_URL);
  });

  afterEach(() => {
    listProjectTeamsSpy.mockReset();
    listTeamsPaginatedSpy.mockReset();
  });

  test("a missing project falls back to matching team names", async () => {
    listProjectTeamsSpy.mockRejectedValue(new ApiError("Not found", 404));
    listTeamsPaginatedSpy.mockImplementation((_org, opts) =>
      Promise.resolve({
        // Like Sentry: `?query=` keeps slugs or names containing it.
        data: sampleTeams.filter(
          (team) => !opts?.query || team.slug.includes(opts.query),
        ),
      }),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "my-org/backnd");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No project 'backnd' in 'my-org'");
    expect(output).toContain("backend");
    expect(output).not.toContain("frontend");
  });

  test("says the project is missing when no team matches either", async () => {
    listProjectTeamsSpy.mockRejectedValue(new ApiError("Not found", 404));
    listTeamsPaginatedSpy.mockResolvedValue({
      data: sampleTeams,
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "my-org/zzzzzz");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain(
      "No project 'zzzzzz' in 'my-org', and no teams named like it.",
    );
  });

  test("errors other than a missing project propagate", async () => {
    listProjectTeamsSpy.mockRejectedValue(new ApiError("Forbidden", 403));

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await expect(
      func.call(context, { limit: 30, json: false }, "my-org/my-project"),
    ).rejects.toThrow("Forbidden");
    expect(listTeamsPaginatedSpy).not.toHaveBeenCalled();
  });

  test("explicit org/project calls listProjectTeams for that project", async () => {
    listProjectTeamsSpy.mockResolvedValue(sampleTeams);

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "my-org/my-project");

    expect(listProjectTeamsSpy).toHaveBeenCalledWith("my-org", "my-project");
  });

  test("explicit org/project outputs JSON from project-scoped fetch", async () => {
    listProjectTeamsSpy.mockResolvedValue(sampleTeams);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, "my-org/my-project");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(2);
  });
});

describe("listCommand.func — auto-detect mode", () => {
  const listTeamsPaginatedSpy = vi.mocked(apiClient.listTeamsPaginated);
  const listOrganizationsSpy = vi.mocked(apiClient.listOrganizations);
  // resolveOrgsForListing is the entry point org-list.ts calls for auto-detect.
  // Mocking resolveAllTargets doesn't work because resolveOrgsForListing calls
  // it internally (same-file call bypasses vi.mock). Mock the outer function.
  const resolveOrgsForListingSpy = vi.mocked(
    resolveTarget.resolveOrgsForListing,
  );

  beforeEach(() => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: [] });
  });

  afterEach(() => {
    listTeamsPaginatedSpy.mockReset();
    listOrganizationsSpy.mockReset();
    resolveOrgsForListingSpy.mockReset();
  });

  test("uses default organization when no org provided", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["default-org"] });
    listTeamsPaginatedSpy.mockResolvedValue({ data: sampleTeams });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    expect(listTeamsPaginatedSpy).toHaveBeenCalledWith("default-org", {
      cursor: undefined,
      perPage: 30,
    });
  });

  test("uses DSN auto-detection when no org and no default", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["detected-org"] });
    listTeamsPaginatedSpy.mockResolvedValue({ data: sampleTeams });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    expect(listTeamsPaginatedSpy).toHaveBeenCalledWith("detected-org", {
      cursor: undefined,
      perPage: 30,
    });
  });

  test("falls back to all orgs when no org specified and no detection", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: [] });
    listOrganizationsSpy.mockResolvedValue([
      { id: "1", slug: "org-a", name: "Org A" },
      { id: "2", slug: "org-b", name: "Org B" },
    ]);
    listTeamsPaginatedSpy.mockResolvedValue({ data: sampleTeams });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    expect(listOrganizationsSpy).toHaveBeenCalled();
  });

  test("outputs JSON in auto-detect mode", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["auto-org"] });
    listTeamsPaginatedSpy.mockResolvedValue({ data: sampleTeams });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, undefined);

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(2);
  });

  test("shows 'No teams found' in auto-detect when empty and single org", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["empty-org"] });
    listTeamsPaginatedSpy.mockResolvedValue({ data: [] });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No teams found");
  });

  test("shows 'No teams found.' fallback when no orgs at all", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: [] });
    listOrganizationsSpy.mockResolvedValue([]);
    listTeamsPaginatedSpy.mockResolvedValue({ data: [] });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No teams found");
  });
});

describe("listCommand.func — org-all mode (cursor pagination)", () => {
  const listTeamsPaginatedSpy = vi.mocked(apiClient.listTeamsPaginated);
  const advancePaginationStateSpy = vi.mocked(
    paginationDb.advancePaginationState,
  );
  const hasPreviousPageSpy = vi.mocked(paginationDb.hasPreviousPage);
  const resolveCursorSpy = vi.mocked(paginationDb.resolveCursor);

  beforeEach(async () => {
    advancePaginationStateSpy.mockReturnValue(undefined);
    hasPreviousPageSpy.mockReturnValue(false);
    setOrgRegion("my-org", DEFAULT_SENTRY_URL);
  });

  afterEach(() => {
    listTeamsPaginatedSpy.mockReset();
    advancePaginationStateSpy.mockReset();
    hasPreviousPageSpy.mockReset();
    resolveCursorSpy.mockReset();
  });

  test("returns paginated JSON with hasMore=false when no nextCursor", async () => {
    listTeamsPaginatedSpy.mockResolvedValue({
      data: sampleTeams,
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 25, json: true }, "my-org/");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed).toHaveProperty("data");
    expect(parsed).toHaveProperty("hasMore", false);
    expect(parsed.data).toHaveLength(2);
    expect(advancePaginationStateSpy).toHaveBeenCalled();
  });

  test("returns paginated JSON with hasMore=true and nextCursor when more pages", async () => {
    listTeamsPaginatedSpy.mockResolvedValue({
      data: sampleTeams,
      nextCursor: "cursor:abc:123",
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 2, json: true }, "my-org/");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed).toHaveProperty("hasMore", true);
    expect(parsed.nextCursor).toContain("cursor:abc:123");
    expect(advancePaginationStateSpy).toHaveBeenCalled();
  });

  test("human output shows table and next page hint when hasMore", async () => {
    listTeamsPaginatedSpy.mockResolvedValue({
      data: sampleTeams,
      nextCursor: "cursor:abc:123",
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 25, json: false }, "my-org/");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("backend");
    expect(output).toContain("more available");
    expect(output).toContain("Next:");
    expect(output).toContain("-c next");
  });

  test("human output shows count without next-page hint when no more", async () => {
    listTeamsPaginatedSpy.mockResolvedValue({
      data: sampleTeams,
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 25, json: false }, "my-org/");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Showing 2 teams");
    expect(output).not.toContain("Next:");
  });

  test("human output 'No teams found' when empty and no cursor", async () => {
    listTeamsPaginatedSpy.mockResolvedValue({
      data: [],
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 25, json: false }, "my-org/");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No teams found in organization 'my-org'.");
  });

  test("uses explicit cursor string when provided", async () => {
    resolveCursorSpy.mockReturnValue({
      cursor: "explicit:cursor:value",
      direction: "next",
    });
    listTeamsPaginatedSpy.mockResolvedValue({
      data: sampleTeams,
    });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      { limit: 25, json: false, cursor: "explicit:cursor:value" },
      "my-org/",
    );

    expect(listTeamsPaginatedSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({ cursor: "explicit:cursor:value" }),
    );
  });

  test("resolves '-c next' cursor from cache", async () => {
    resolveCursorSpy.mockReturnValue({
      cursor: "cached:cursor:456",
      direction: "next",
    });
    listTeamsPaginatedSpy.mockResolvedValue({
      data: sampleTeams,
    });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      { limit: 25, json: false, cursor: "next" },
      "my-org/",
    );

    expect(listTeamsPaginatedSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({ cursor: "cached:cursor:456" }),
    );
  });

  test("throws ValidationError when '-c next' has no saved state", async () => {
    resolveCursorSpy.mockImplementation(() => {
      throw new ValidationError(
        "No next page saved for this query. Run without --cursor first.",
        "cursor",
      );
    });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);

    await expect(
      func.call(context, { limit: 25, json: false, cursor: "next" }, "my-org/"),
    ).rejects.toThrow("No next page saved");
  });

  test("throws ValidationError when --cursor used outside org-all mode", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(listCommand);

    await expect(
      func.call(
        context,
        { limit: 25, json: false, cursor: "some-cursor" },
        "my-org/my-project",
      ),
    ).rejects.toThrow(ValidationError);
  });

  test("passes perPage from limit to paginated call", async () => {
    listTeamsPaginatedSpy.mockResolvedValue({
      data: [],
    });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 10, json: false }, "my-org/");

    expect(listTeamsPaginatedSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({ perPage: 10 }),
    );
  });
});

describe("listCommand.func — name filter", () => {
  const listTeamsPaginatedSpy = vi.mocked(apiClient.listTeamsPaginated);
  const resolveOrgsForListingSpy = vi.mocked(
    resolveTarget.resolveOrgsForListing,
  );

  beforeEach(() => {
    setOrgRegion("test-org", DEFAULT_SENTRY_URL);
    listTeamsPaginatedSpy.mockResolvedValue({
      data: sampleTeams,
    });
  });

  afterEach(() => {
    listTeamsPaginatedSpy.mockReset();
    resolveOrgsForListingSpy.mockReset();
  });

  async function runJson(...args: (string | undefined)[]) {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, ...args);
    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    const items: SentryTeam[] = Array.isArray(parsed) ? parsed : parsed.data;
    return items.map((team) => team.slug);
  }

  test("<org>/<glob> reads every page and keeps matching teams", async () => {
    expect(await runJson("test-org/front*")).toEqual(["frontend"]);
    // A filter walks the pages, letting the server narrow them to names containing the glob's text.
    expect(listTeamsPaginatedSpy).toHaveBeenCalledWith("test-org", {
      cursor: undefined,
      perPage: 100,
      query: "front",
    });
  });

  test("a bare name that is no project matches team names", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["test-org"] });
    const classifySpy = vi
      .mocked(resolveTarget.classifyProjectSearchTarget)
      .mockResolvedValue({
        kind: "not-found",
        suggestions: [],
        displaySlug: "backnd",
        scopedOrg: undefined,
      });
    try {
      expect(await runJson("backnd")).toEqual(["backend"]);
    } finally {
      classifySpy.mockReset();
    }
  });

  test("a lone glob filters the auto-detected org", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["test-org"] });
    expect(await runJson("*end")).toEqual(["backend", "frontend"]);
    expect(await runJson("back*")).toEqual(["backend"]);
  });
});
