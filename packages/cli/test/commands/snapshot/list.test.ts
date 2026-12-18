/**
 * Tests for `sentry snapshot list`.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { listCommand } from "../../../src/commands/snapshot/list.js";
import type { SnapshotListItem } from "../../../src/lib/api/preprod-artifacts.js";
import type { Writer } from "../../../src/types/index.js";
import { loadCommand } from "../../helpers.js";

vi.mock("../../../src/lib/api/preprod-artifacts.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../src/lib/api/preprod-artifacts.js")
    >();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as preprod from "../../../src/lib/api/preprod-artifacts.js";

vi.mock("../../../src/lib/db/pagination.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/db/pagination.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as paginationDb from "../../../src/lib/db/pagination.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";

function sampleSnapshot(
  overrides: Partial<SnapshotListItem> = {},
): SnapshotListItem {
  return {
    head_artifact_id: "1234",
    project_id: "42",
    project_slug: "mobile",
    app_id: "com.example.app",
    state: "PROCESSED",
    image_count: 12,
    is_selective: false,
    date_added: "2026-12-18T12:00:00Z",
    vcs_info: { head_ref: "main", head_sha: "abcdef0123456789" },
    ...overrides,
  };
}

function createContext() {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite, isTTY: true },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
      commandPrefix: ["sentry", "snapshot", "list"],
    },
    output: () => stdoutWrite.mock.calls.map((call) => call[0]).join(""),
  };
}

describe("snapshot list", () => {
  let listSpy: ReturnType<typeof vi.spyOn>;
  let resolveTargetSpy: ReturnType<typeof vi.spyOn>;
  let resolveCursorSpy: ReturnType<typeof vi.spyOn>;
  let hasPreviousPageSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    listSpy = vi.spyOn(preprod, "listSnapshots");
    resolveTargetSpy = vi.spyOn(resolveTarget, "resolveOrgOptionalTarget");
    resolveCursorSpy = vi.spyOn(paginationDb, "resolveCursor").mockReturnValue({
      cursor: undefined,
      direction: "next",
    });
    vi.spyOn(paginationDb, "advancePaginationState").mockReturnValue(undefined);
    hasPreviousPageSpy = vi
      .spyOn(paginationDb, "hasPreviousPage")
      .mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("lists a project's snapshots as a JSON page", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "mobile" });
    listSpy.mockResolvedValue({
      data: [sampleSnapshot()],
      nextCursor: "0:25:0",
    });

    const { context, output } = createContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      {
        "app-id": "com.example.app",
        branch: "main",
        limit: 25,
        json: true,
        fresh: false,
      },
      "test-org/mobile",
    );

    expect(listSpy).toHaveBeenCalledWith("test-org", {
      project: "mobile",
      appId: "com.example.app",
      branch: "main",
      cursor: undefined,
      perPage: 25,
    });
    expect(JSON.parse(output())).toMatchObject({
      data: [{ head_artifact_id: "1234", project_slug: "mobile" }],
      hasMore: true,
      hasPrev: false,
      nextCursor: "0:25:0",
    });
  });

  test("keeps the filters in the pagination context and hints", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org" });
    resolveCursorSpy.mockReturnValue({
      cursor: "prev-page",
      direction: "prev",
    });
    hasPreviousPageSpy.mockReturnValue(true);
    listSpy.mockResolvedValue({ data: [sampleSnapshot()], nextCursor: "next" });

    const { context, output } = createContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      { branch: "main", limit: 10, json: false, fresh: false, cursor: "prev" },
      "test-org/",
    );

    expect(resolveCursorSpy).toHaveBeenCalledWith(
      "prev",
      "snapshot-list",
      expect.stringContaining("main"),
    );
    expect(listSpy).toHaveBeenCalledWith(
      "test-org",
      expect.objectContaining({ cursor: "prev-page", perPage: 10 }),
    );
    expect(output()).toContain("Snapshots in test-org (all projects)");
    expect(output()).toContain("1234");
    expect(output()).toContain(
      "sentry snapshot list test-org/ -c next --branch main --limit 10",
    );
  });

  test("says so when there are no snapshots", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org" });
    listSpy.mockResolvedValue({ data: [] });

    const { context, output } = createContext();
    const func = await loadCommand(listCommand);
    await func.call(context, { limit: 25, json: false, fresh: false });

    expect(output()).toContain("No snapshots found.");
  });
});
