/**
 * Repository List Command Tests
 *
 * Tests for the repo list command in src/commands/repo/list.ts.
 * Covers all four target modes (auto-detect, explicit, project-search, org-all)
 * plus cursor pagination, --cursor next/prev, and error paths.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { listCommand } from "../../../src/commands/repo/list.js";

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
import { ValidationError } from "../../../src/lib/errors.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { SentryRepository } from "../../../src/types/sentry.js";
import { loadCommand, at } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

// Sample test data
const sampleRepos: SentryRepository[] = [
  {
    id: "123",
    name: "getsentry/sentry",
    url: "https://github.com/getsentry/sentry",
    provider: { id: "integrations:github", name: "GitHub" },
    status: "active",
    dateCreated: "2024-01-15T10:00:00Z",
    integrationId: "456",
    externalSlug: "getsentry/sentry",
    externalId: "12345",
  },
  {
    id: "124",
    name: "getsentry/sentry-javascript",
    url: "https://github.com/getsentry/sentry-javascript",
    provider: { id: "integrations:github", name: "GitHub" },
    status: "active",
    dateCreated: "2024-01-16T11:00:00Z",
    integrationId: "456",
    externalSlug: "getsentry/sentry-javascript",
    externalId: "12346",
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
  const listRepositoriesPaginatedSpy = vi.mocked(
    apiClient.listRepositoriesPaginated,
  );
  const findProjectsBySlugSpy = vi.mocked(apiClient.findProjectsBySlug);

  afterEach(() => {
    listRepositoriesPaginatedSpy.mockReset();
    findProjectsBySlugSpy.mockReset();
  });

  test("outputs JSON array when --json flag is set", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { id: "1", slug: "test-proj", name: "test-proj", orgSlug: "test-org" },
      ],
      orgs: [],
    });
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, "test-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].name).toBe("getsentry/sentry");
    expect(parsed[1].name).toBe("getsentry/sentry-javascript");
  });

  test("outputs empty JSON array when no repos found with --json", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { id: "1", slug: "test-proj", name: "test-proj", orgSlug: "test-org" },
      ],
      orgs: [],
    });
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: [] });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, "test-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(JSON.parse(output)).toEqual([]);
  });

  test("writes 'No repositories found' when empty without --json", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { id: "1", slug: "test-proj", name: "test-proj", orgSlug: "test-org" },
      ],
      orgs: [],
    });
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: [] });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "test-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No repositories found");
  });

  test("writes header and rows for human output", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { id: "1", slug: "test-proj", name: "test-proj", orgSlug: "test-org" },
      ],
      orgs: [],
    });
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "test-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("ORG");
    expect(output).toContain("NAME");
    expect(output).toContain("PROVIDER");
    expect(output).toContain("STATUS");
    expect(output).toContain("URL");
    // Box-drawing tables may wrap long values across lines —
    // check for substrings that fit within a single row
    expect(output).toContain("getsentry/sentr");
    expect(output).toContain("javascript");
    expect(output).toContain("GitHub");
    expect(output).toContain("active");
  });

  test("shows count when results exceed limit", async () => {
    const manyRepos = Array.from({ length: 5 }, (_, i) => ({
      ...at(sampleRepos, 0),
      id: String(i),
      name: `repo-${i}`,
    }));
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { id: "1", slug: "test-proj", name: "test-proj", orgSlug: "test-org" },
      ],
      orgs: [],
    });
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: manyRepos,
      nextCursor: "0:5:0",
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 5, json: false }, "test-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Showing 5 repositories (more available)");
  });

  test("shows all repos when count is under limit", async () => {
    findProjectsBySlugSpy.mockResolvedValue({
      projects: [
        { id: "1", slug: "test-proj", name: "test-proj", orgSlug: "test-org" },
      ],
      orgs: [],
    });
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "test-proj");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Showing 2 repositories");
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

describe("listCommand.func — explicit org/project (org-scoped with note)", () => {
  const listRepositoriesPaginatedSpy = vi.mocked(
    apiClient.listRepositoriesPaginated,
  );

  beforeEach(async () => {
    setOrgRegion("my-org", DEFAULT_SENTRY_URL);
    // `<org>/<name>` tries repository names first; none is like `my-project`.
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: sampleRepos,
    });
  });

  afterEach(() => {
    listRepositoriesPaginatedSpy.mockReset();
  });

  test("<org>/<name> keeps repositories named like it", async () => {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      { limit: 30, json: true },
      "my-org/sentry-javascript",
    );

    const parsed = JSON.parse(stdoutWrite.mock.calls.map((c) => c[0]).join(""));
    const items = Array.isArray(parsed) ? parsed : parsed.data;
    expect(items.map((repo: { name: string }) => repo.name)).toEqual([
      "getsentry/sentry-javascript",
    ]);
    // The server narrows by name; the whole-org listing is never read.
    expect(listRepositoriesPaginatedSpy).toHaveBeenCalledWith("my-org", {
      cursor: undefined,
      perPage: 100,
      query: "sentry-javascript",
    });
  });

  test("<org>/<name> fuzzily matches the repo name without its owner", async () => {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      { limit: 30, json: true },
      "my-org/sentry-javscript",
    );

    const parsed = JSON.parse(stdoutWrite.mock.calls.map((c) => c[0]).join(""));
    const items = Array.isArray(parsed) ? parsed : parsed.data;
    expect(items.map((repo: { name: string }) => repo.name)).toEqual([
      "getsentry/sentry-javascript",
    ]);
    // Matched by name, so no whole-org fallback.
  });

  test("<org>/<glob> with no matches stays empty", async () => {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, "my-org/other/*");

    const parsed = JSON.parse(stdoutWrite.mock.calls.map((c) => c[0]).join(""));
    const items = Array.isArray(parsed) ? parsed : parsed.data;
    expect(items).toEqual([]);
    // A glob is never a project slug: no whole-org fallback.
  });

  test("explicit org/project uses org part (repos are org-scoped)", async () => {
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "my-org/my-project");

    expect(listRepositoriesPaginatedSpy).toHaveBeenCalledWith("my-org", {
      cursor: undefined,
      perPage: 30,
    });
  });

  test("explicit org/project writes org-scoped note in human output", async () => {
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, "my-org/my-project");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("org-scoped");
  });

  test("explicit org/project suppresses note in JSON output", async () => {
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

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
  const listRepositoriesPaginatedSpy = vi.mocked(
    apiClient.listRepositoriesPaginated,
  );
  const listOrganizationsSpy = vi.mocked(apiClient.listOrganizations);
  const resolveOrgsForListingSpy = vi.mocked(
    resolveTarget.resolveOrgsForListing,
  );

  beforeEach(() => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: [] });
  });

  afterEach(() => {
    listRepositoriesPaginatedSpy.mockReset();
    listOrganizationsSpy.mockReset();
    resolveOrgsForListingSpy.mockReset();
  });

  test("uses default organization when no org provided", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["default-org"] });
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    expect(listRepositoriesPaginatedSpy).toHaveBeenCalledWith("default-org", {
      cursor: undefined,
      perPage: 30,
    });
  });

  test("uses DSN auto-detection when no org and no default", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["detected-org"] });
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    expect(listRepositoriesPaginatedSpy).toHaveBeenCalledWith("detected-org", {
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
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    expect(listOrganizationsSpy).toHaveBeenCalled();
  });

  test("outputs JSON in auto-detect mode", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["auto-org"] });
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: sampleRepos });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: true }, undefined);

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(2);
  });

  test("shows 'No repositories found' in auto-detect when empty and single org", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: ["empty-org"] });
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: [] });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No repositories found");
  });

  test("shows 'No repositories found.' fallback when no orgs at all", async () => {
    resolveOrgsForListingSpy.mockResolvedValue({ orgs: [] });
    listOrganizationsSpy.mockResolvedValue([]);
    listRepositoriesPaginatedSpy.mockResolvedValue({ data: [] });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 30, json: false }, undefined);

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No repositories found");
  });
});

describe("listCommand.func — org-all mode (cursor pagination)", () => {
  const listRepositoriesPaginatedSpy = vi.mocked(
    apiClient.listRepositoriesPaginated,
  );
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
    listRepositoriesPaginatedSpy.mockReset();
    advancePaginationStateSpy.mockReset();
    hasPreviousPageSpy.mockReset();
    resolveCursorSpy.mockReset();
  });

  test("returns paginated JSON with hasMore=false when no nextCursor", async () => {
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: sampleRepos,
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
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: sampleRepos,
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
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: sampleRepos,
      nextCursor: "cursor:abc:123",
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 25, json: false }, "my-org/");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    // Box-drawing tables may wrap long values across lines —
    // check for substrings that fit within a single row
    expect(output).toContain("getsentry/sentr");
    expect(output).toContain("more available");
    expect(output).toContain("Next:");
    expect(output).toContain("-c next");
  });

  test("human output shows count without next-page hint when no more", async () => {
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: sampleRepos,
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 25, json: false }, "my-org/");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Showing 2 repositories");
    expect(output).not.toContain("Next:");
  });

  test("human output 'No repositories found' when empty and no cursor", async () => {
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: [],
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 25, json: false }, "my-org/");

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("No repositories found in organization 'my-org'.");
  });

  test("uses explicit cursor string when provided", async () => {
    resolveCursorSpy.mockReturnValue({
      cursor: "explicit:cursor:value",
      direction: "next",
    });
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: sampleRepos,
    });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      { limit: 25, json: false, cursor: "explicit:cursor:value" },
      "my-org/",
    );

    expect(listRepositoriesPaginatedSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({ cursor: "explicit:cursor:value" }),
    );
  });

  test("resolves '-c next' cursor from cache", async () => {
    resolveCursorSpy.mockReturnValue({
      cursor: "cached:cursor:456",
      direction: "next",
    });
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: sampleRepos,
    });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      { limit: 25, json: false, cursor: "next" },
      "my-org/",
    );

    expect(listRepositoriesPaginatedSpy).toHaveBeenCalledWith(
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
    listRepositoriesPaginatedSpy.mockResolvedValue({
      data: [],
    });

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 10, json: false }, "my-org/");

    expect(listRepositoriesPaginatedSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({ perPage: 10 }),
    );
  });
});
