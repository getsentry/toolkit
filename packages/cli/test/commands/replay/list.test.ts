/**
 * Replay List Command Tests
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
import { listCommand, parseSort } from "../../../src/commands/replay/list.js";
import { ApiError, ValidationError } from "../../../src/lib/errors.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";

vi.mock("../../../src/lib/db/pagination.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/db/pagination.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as paginationDb from "../../../src/lib/db/pagination.js";
import { LIST_PERIOD_FLAG } from "../../../src/lib/list-command.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import { parsePeriod } from "../../../src/lib/time-range.js";
import {
  REPLAY_LIST_FIELDS,
  type ReplayListItem,
} from "../../../src/types/index.js";
import { loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

describe("parseSort", () => {
  test("accepts supported sort values", () => {
    expect(parseSort("date")).toBe("-started_at");
    expect(parseSort("duration")).toBe("-duration");
    expect(parseSort("errors")).toBe("-count_errors");
    expect(parseSort("-count_rage_clicks")).toBe("-count_rage_clicks");
  });

  test("throws for invalid sort value", () => {
    expect(() => parseSort("invalid")).toThrow("Invalid sort value");
  });
});

describe("listCommand.func", () => {
  let listReplaysSpy: MockInstance<(typeof apiClient)["listReplays"]>;
  let resolveTargetSpy: MockInstance<
    (typeof resolveTarget)["resolveOrgOptionalTarget"]
  >;
  let resolveCursorSpy: MockInstance<(typeof paginationDb)["resolveCursor"]>;
  let advancePaginationStateSpy: MockInstance<
    (typeof paginationDb)["advancePaginationState"]
  >;
  let hasPreviousPageSpy: MockInstance<
    (typeof paginationDb)["hasPreviousPage"]
  >;

  const sampleReplays: ReplayListItem[] = [
    {
      id: "346789a703f6454384f1de473b8b9fcc",
      count_errors: 2,
      count_segments: 5,
      duration: 125,
      error_ids: [],
      info_ids: [],
      started_at: "2025-01-30T14:32:15+00:00",
      tags: {},
      project_id: "42",
      trace_ids: [],
      urls: [],
      user: { display_name: "Test User" },
      warning_ids: [],
      releases: [],
    },
  ];

  function createMockContext() {
    const stdoutWrite = vi.fn<Writer["write"]>(() => true);
    return {
      context: {
        stdout: { write: stdoutWrite, isTTY: true },
        stderr: { write: vi.fn<Writer["write"]>(() => true) },
        cwd: "/tmp",
        commandPrefix: ["sentry", "replay", "list"],
      },
      stdoutWrite,
    };
  }

  beforeEach(() => {
    listReplaysSpy = vi.spyOn(apiClient, "listReplays");
    resolveTargetSpy = vi.spyOn(resolveTarget, "resolveOrgOptionalTarget");
    resolveCursorSpy = vi.spyOn(paginationDb, "resolveCursor").mockReturnValue({
      cursor: undefined,
      direction: "next" as const,
    });
    advancePaginationStateSpy = vi
      .spyOn(paginationDb, "advancePaginationState")
      .mockReturnValue(undefined);
    hasPreviousPageSpy = vi
      .spyOn(paginationDb, "hasPreviousPage")
      .mockReturnValue(false);
  });

  afterEach(() => {
    listReplaysSpy.mockRestore();
    resolveTargetSpy.mockRestore();
    resolveCursorSpy.mockRestore();
    advancePaginationStateSpy.mockRestore();
    hasPreviousPageSpy.mockRestore();
  });

  test("renders JSON output and forwards project scope", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    listReplaysSpy.mockResolvedValue({
      data: sampleReplays,
      nextCursor: "0:25:0",
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      { limit: 25, json: true, period: parsePeriod("7d"), sort: "-started_at" },
      "test-org/cli",
    );

    expect(listReplaysSpy).toHaveBeenCalledWith("test-org", {
      environment: undefined,
      fields: [...REPLAY_LIST_FIELDS],
      limit: 25,
      projectSlugs: ["cli"],
      query: undefined,
      sort: "-started_at",
      cursor: undefined,
      statsPeriod: "7d",
    });

    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.hasMore).toBe(true);
    expect(parsed.hasPrev).toBe(false);
    expect(parsed.nextCursor).toBe("0:25:0");
    expect(parsed.data[0].id).toBe(sampleReplays[0]?.id);
  });

  test("converts a search-query parse 400 to a ValidationError when --query is set", async () => {
    // replay list must wrap listReplays with toSearchQueryError — a bad user
    // --query is a user mistake, not a reported CLI bug.
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    listReplaysSpy.mockRejectedValue(
      new ApiError("bad", 400, "Error parsing search query: bad field"),
    );

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await expect(
      func.call(
        context,
        {
          limit: 25,
          json: true,
          period: parsePeriod("7d"),
          sort: "-started_at",
          query: "bad:::query",
        },
        "test-org/cli",
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("keeps a search-query parse 400 as a reported ApiError when no --query is set", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    listReplaysSpy.mockRejectedValue(
      new ApiError("bad", 400, "Error parsing search query: bad field"),
    );

    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await expect(
      func.call(
        context,
        {
          limit: 25,
          json: true,
          period: parsePeriod("7d"),
          sort: "-started_at",
        },
        "test-org/cli",
      ),
    ).rejects.toBeInstanceOf(ApiError);
  });

  test("the deprecated --environment still filters, and points to --query", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    listReplaysSpy.mockResolvedValue({
      data: sampleReplays,
    });

    const warn = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const { context } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      {
        environment: ["production,canary", "staging"],
        limit: 25,
        json: true,
        period: parsePeriod("7d"),
        sort: "-started_at",
      },
      "test-org/cli",
    );

    expect(listReplaysSpy).toHaveBeenCalledWith("test-org", {
      environment: ["production", "canary", "staging"],
      fields: [...REPLAY_LIST_FIELDS],
      limit: 25,
      projectSlugs: ["cli"],
      query: undefined,
      sort: "-started_at",
      cursor: undefined,
      statsPeriod: "7d",
    });
    const stderr = warn.mock.calls.map((call) => String(call[0])).join("");
    warn.mockRestore();
    expect(stderr).toContain("--environment is deprecated: use --query");
  });

  test("renders human output with a replay hint", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    listReplaysSpy.mockResolvedValue({ data: sampleReplays });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      {
        limit: 25,
        json: false,
        period: parsePeriod("7d"),
        sort: "-started_at",
      },
      "test-org/cli",
    );

    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    expect(output).toContain("Recent replays in test-org/cli:");
    expect(output).toContain("Test User");
    expect(output).toContain("346789a703f6454384f1de473b8b9fcc");
    expect(output).toContain("Showing 1 replay.");
    expect(output).toContain("sentry replay view test-org/");
  });

  test("omits --period in next-page hints for the shared default period", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    listReplaysSpy.mockResolvedValue({
      data: sampleReplays,
      nextCursor: "0:25:0",
    });

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(listCommand);
    await func.call(
      context,
      {
        limit: 25,
        json: false,
        period: parsePeriod(LIST_PERIOD_FLAG.default),
        sort: "-started_at",
      },
      "test-org/cli",
    );

    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    expect(output).toContain("sentry replay list test-org/cli -c next");
    expect(output).not.toContain("--period");
  });
});
