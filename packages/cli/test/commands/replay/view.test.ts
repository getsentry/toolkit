/**
 * Replay View Command Tests
 */

import type { ArgumentParseError } from "@stricli/core";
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
  parseReplayArguments,
  type ReplayArguments,
  replayArguments,
  viewCommand,
} from "../../../src/commands/replay/view.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";

vi.mock("../../../src/lib/browser.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/browser.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as browser from "../../../src/lib/browser.js";
import {
  ApiError,
  ContextError,
  HostScopeError,
  ResolutionError,
  ValidationError,
} from "../../../src/lib/errors.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

import { applyBoundPositionals } from "../../../src/lib/positional-parse.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { ReplayDetails } from "../../../src/types/index.js";
import { loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

const REPLAY_ID = "346789a703f6454384f1de473b8b9fcc";
const TRACE_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function sampleReplay(overrides: Partial<ReplayDetails> = {}): ReplayDetails {
  return {
    id: REPLAY_ID,
    count_errors: 2,
    count_segments: 5,
    duration: 125,
    error_ids: [],
    info_ids: [],
    started_at: "2025-01-30T14:32:15+00:00",
    tags: {},
    project_id: "42",
    trace_ids: [TRACE_ID],
    urls: [],
    user: { display_name: "Test User" },
    warning_ids: [],
    releases: [],
    ...overrides,
  };
}

describe("parseReplayArguments", () => {
  const ORG_ALL = { type: "org-all", org: "test-org" };
  const EXPLICIT = { type: "explicit", org: "test-org", project: "cli" };

  test("parses replay ID only", () => {
    const result = parseReplayArguments([REPLAY_ID]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual({ type: "auto-detect" });
  });

  test("parses org/replay-id shorthand", () => {
    const result = parseReplayArguments([`test-org/${REPLAY_ID}`]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual(ORG_ALL);
  });

  test("normalizes dashed org/replay-id shorthand", () => {
    const result = parseReplayArguments([
      "test-org/346789a7-03f6-4543-84f1-de473b8b9fcc",
    ]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual(ORG_ALL);
  });

  test("parses org/project/replay-id form", () => {
    const result = parseReplayArguments([`test-org/cli/${REPLAY_ID}`]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual(EXPLICIT);
  });

  test("ignores a slash pasted after the replay ID", () => {
    const result = parseReplayArguments([`test-org/cli/${REPLAY_ID}/`]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual(EXPLICIT);
  });

  test("parses target and replay ID as two arguments", () => {
    const result = parseReplayArguments(["test-org/cli", REPLAY_ID]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual(EXPLICIT);
    expect(result.warnings).toEqual([]);
  });

  test("parses replay URL", () => {
    const result = parseReplayArguments([
      `https://sentry.io/organizations/test-org/explore/replays/${REPLAY_ID}/`,
    ]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual(ORG_ALL);
    expect(result.baseUrl).toBe("https://sentry.io");
  });

  test("parses legacy replay URL", () => {
    const result = parseReplayArguments([
      `https://test-org.sentry.io/replays/${REPLAY_ID}/`,
    ]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual(ORG_ALL);
  });

  test("throws ContextError for a Sentry URL without a replay ID", () => {
    expect(() =>
      parseReplayArguments(["https://sentry.io/organizations/test-org/"]),
    ).toThrow(ContextError);
  });

  test("detects swapped args", () => {
    const result = parseReplayArguments([REPLAY_ID, "test-org/cli"]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual(EXPLICIT);
    expect(result.warnings).toEqual([
      `Arguments appear reversed. Interpreting as: test-org/cli ${REPLAY_ID}`,
    ]);
  });

  test("throws ContextError without arguments", () => {
    expect(() => parseReplayArguments([])).toThrow(ContextError);
    expect(() => parseReplayArguments([" "])).toThrow(ContextError);
    expect(() => parseReplayArguments(["test-org/cli", ""])).toThrow(
      ContextError,
    );
  });

  test("an empty target before the replay ID auto-detects", () => {
    // e.g. `sentry replay view "$ORG" <replay-id>` with `$ORG` unset
    const result = parseReplayArguments(["", REPLAY_ID]);
    expect(result.replayId).toBe(REPLAY_ID);
    expect(result.target).toEqual({ type: "auto-detect" });
  });

  test("throws ContextError for org/project with no replay ID", () => {
    expect(() => parseReplayArguments(["test-org/cli"])).toThrow(ContextError);
    expect(() => parseReplayArguments(["test-org/cli/"])).toThrow(ContextError);
  });

  test("throws ValidationError for an invalid replay ID", () => {
    expect(() => parseReplayArguments(["not-hex"])).toThrow(ValidationError);
    expect(() => parseReplayArguments(["test-org/cli", "not-hex"])).toThrow(
      ValidationError,
    );
  });

  test("ignores extra positional args with a warning", () => {
    expect(
      parseReplayArguments(["test-org/cli", REPLAY_ID, "extra-arg"]),
    ).toMatchObject({
      replayId: REPLAY_ID,
      target: { type: "explicit", org: "test-org", project: "cli" },
      warnings: [expect.stringContaining("Extra arguments ignored: extra-arg")],
    });
  });
});

describe("viewCommand.func", () => {
  let getProjectSpy: MockInstance<(typeof apiClient)["getProject"]>;
  let resolveReplaySpy: MockInstance<(typeof apiClient)["resolveReplay"]>;
  let getReplayRecordingSegmentsSpy: MockInstance<
    (typeof apiClient)["getReplayRecordingSegments"]
  >;
  let getTraceMetaSpy: MockInstance<(typeof apiClient)["getTraceMeta"]>;
  let listIssuesPaginatedSpy: MockInstance<
    (typeof apiClient)["listIssuesPaginated"]
  >;
  let resolveTargetSpy: MockInstance<
    (typeof resolveTarget)["resolveOrgOptionalTarget"]
  >;
  let openInBrowserSpy: MockInstance<(typeof browser)["openInBrowser"]>;

  function createMockContext() {
    const stdoutWrite = vi.fn<Writer["write"]>(() => true);
    return {
      context: {
        stdout: { write: stdoutWrite },
        stderr: { write: vi.fn<Writer["write"]>(() => true) },
        cwd: "/tmp",
      },
      stdoutWrite,
    };
  }

  beforeEach(() => {
    getProjectSpy = vi.spyOn(apiClient, "getProject").mockResolvedValue({
      id: "42",
      slug: "cli",
      name: "CLI",
    });
    resolveReplaySpy = vi.spyOn(apiClient, "resolveReplay");
    getReplayRecordingSegmentsSpy = vi
      .spyOn(apiClient, "getReplayRecordingSegments")
      .mockResolvedValue([
        [
          {
            timestamp: 1_735_500_000_000,
            data: { href: "/checkout" },
          },
        ],
      ]);
    getTraceMetaSpy = vi.spyOn(apiClient, "getTraceMeta").mockResolvedValue({
      errorsCount: 2,
      logsCount: 4,
      metricsCount: 0,
      performanceIssuesCount: 1,
      spansCount: 8,
      spansCountMap: {},
      transactionChildCountMap: [],
    });
    listIssuesPaginatedSpy = vi
      .spyOn(apiClient, "listIssuesPaginated")
      .mockResolvedValue({
        data: [
          {
            id: "100",
            shortId: "CLI-123",
            title: "Checkout error",
          },
        ],
      });
    resolveTargetSpy = vi.spyOn(resolveTarget, "resolveOrgOptionalTarget");
    openInBrowserSpy = vi.spyOn(browser, "openInBrowser").mockResolvedValue();
  });

  afterEach(() => {
    getProjectSpy.mockRestore();
    resolveReplaySpy.mockRestore();
    getReplayRecordingSegmentsSpy.mockRestore();
    getTraceMetaSpy.mockRestore();
    listIssuesPaginatedSpy.mockRestore();
    resolveTargetSpy.mockRestore();
    openInBrowserSpy.mockRestore();
  });

  test("renders JSON output", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    resolveReplaySpy.mockResolvedValue(
      sampleReplay({
        error_ids: ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
      }),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: true, web: false, fresh: false },
      REPLAY_ID,
    );

    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.id).toBe(REPLAY_ID);
    expect(parsed.org).toBe("test-org");
    expect(parsed.activity[0]?.label).toBe("page.view");
    expect(parsed.relatedIssues[0]?.shortId).toBe("CLI-123");
    expect(parsed.relatedTraces[0]?.spanCount).toBe(8);
    expect(parsed.trace_ids[0]).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(getReplayRecordingSegmentsSpy).toHaveBeenCalledWith(
      "test-org",
      "42",
      REPLAY_ID,
      { expectedSegments: 5 },
    );
    expect(listIssuesPaginatedSpy).toHaveBeenCalledWith(
      "test-org",
      "",
      expect.objectContaining({
        perPage: 1,
        query: "event.id:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      }),
    );
  });

  test("opens the replay in the browser with --web", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    resolveReplaySpy.mockResolvedValue(sampleReplay());

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: true, fresh: false },
      `test-org/${REPLAY_ID}`,
    );

    expect(openInBrowserSpy).toHaveBeenCalledWith(
      "https://test-org.sentry.io/explore/replays/346789a703f6454384f1de473b8b9fcc/",
      "replay",
    );
  });

  test("opens the replay URL target from a replay URL with --web", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org" });
    resolveReplaySpy.mockResolvedValue(sampleReplay());

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: true, fresh: false },
      `https://sentry.io/organizations/test-org/explore/replays/${REPLAY_ID}/`,
    );

    expect(openInBrowserSpy).toHaveBeenCalledWith(
      "https://test-org.sentry.io/explore/replays/346789a703f6454384f1de473b8b9fcc/",
      "replay",
    );
  });

  test("opens the linked replay id in the browser when given a trace id", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    resolveReplaySpy.mockResolvedValue(sampleReplay());

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: true, fresh: false },
      TRACE_ID,
    );

    expect(openInBrowserSpy).toHaveBeenCalledWith(
      "https://test-org.sentry.io/explore/replays/346789a703f6454384f1de473b8b9fcc/",
      "replay",
    );
  });

  test("converts missing replays into ResolutionError", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    resolveReplaySpy.mockRejectedValue(
      new ApiError("Failed to get replay", 404, "Not Found"),
    );

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    await expect(
      func.call(context, { json: false, web: false, fresh: false }, REPLAY_ID),
    ).rejects.toThrow(ResolutionError);
  });

  test("rejects replays outside the explicit project scope", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    resolveReplaySpy.mockResolvedValue(sampleReplay({ project_id: "999" }));

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    await expect(
      func.call(context, { json: false, web: false, fresh: false }, REPLAY_ID),
    ).rejects.toThrow(ResolutionError);
  });

  test("rejects replays outside the explicit project scope with --web", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    resolveReplaySpy.mockResolvedValue(sampleReplay({ project_id: "999" }));

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);

    await expect(
      func.call(context, { json: false, web: true, fresh: false }, REPLAY_ID),
    ).rejects.toThrow(ResolutionError);
    expect(openInBrowserSpy).not.toHaveBeenCalled();
  });

  test("allows archived replays with no project ID in explicit project scope", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    resolveReplaySpy.mockResolvedValue(
      sampleReplay({
        count_segments: 0,
        is_archived: true,
        project_id: null,
      }),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: true, web: false, fresh: false },
      REPLAY_ID,
    );

    expect(getProjectSpy).not.toHaveBeenCalled();
    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.is_archived).toBe(true);
  });

  test("renders activity and related sections in human output", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    resolveReplaySpy.mockResolvedValue(
      sampleReplay({
        error_ids: ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
        urls: ["/checkout"],
      }),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: false, fresh: false },
      REPLAY_ID,
    );

    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    expect(output).toContain("Activity");
    expect(output).toContain("page.view");
    expect(output).toContain("Related");
    expect(output).toContain("CLI-123");
    expect(output).toContain("sentry trace view test-org/");
  });

  test("anchors activity offsets to the replay start time", async () => {
    resolveTargetSpy.mockResolvedValue({ org: "test-org", project: "cli" });
    resolveReplaySpy.mockResolvedValue(
      sampleReplay({
        started_at: "2025-01-01T00:00:00.000Z",
      }),
    );
    getReplayRecordingSegmentsSpy.mockResolvedValue([
      [
        {
          timestamp: Date.parse("2025-01-01T00:00:05.000Z"),
          data: { href: "/checkout" },
        },
      ],
    ]);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: false, fresh: false },
      REPLAY_ID,
    );

    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    expect(output).toContain("5s");
  });

  describe("--activity", () => {
    const START = Date.parse("2025-01-01T00:00:00.000Z");

    function breadcrumb(seconds: number, payload: Record<string, unknown>) {
      const timestamp = START / 1000 + seconds;
      return {
        type: 5,
        timestamp: timestamp * 1000,
        data: { tag: "breadcrumb", payload: { timestamp, ...payload } },
      };
    }

    function request(seconds: number, path: string, statusCode: number) {
      const startTimestamp = START / 1000 + seconds;
      return {
        type: 5,
        timestamp: startTimestamp * 1000,
        data: {
          tag: "performanceSpan",
          payload: {
            op: "resource.fetch",
            description: path,
            startTimestamp,
            endTimestamp: startTimestamp + 0.5,
            data: { method: "GET", statusCode },
          },
        },
      };
    }

    const click = (seconds: number, selector: string) =>
      breadcrumb(seconds, { category: "ui.click", message: selector });

    beforeEach(() => {
      resolveTargetSpy.mockResolvedValue({ org: "test-org" });
      resolveReplaySpy.mockResolvedValue(
        sampleReplay({ started_at: "2025-01-01T00:00:00.000Z" }),
      );
      // More than the 6 events shown without the flag, over two segments.
      getReplayRecordingSegmentsSpy.mockResolvedValue([
        [1, 2, 3, 4, 5, 6, 7].map((second) => click(second, `#item-${second}`)),
        [request(70, "/api/ok", 200), request(65, "/api/broken", 500)],
      ]);
    });

    async function view(flags: Record<string, unknown>) {
      const { context, stdoutWrite } = createMockContext();
      const func = await loadCommand(viewCommand);
      await func.call(
        context,
        { json: true, web: false, fresh: false, ...flags },
        REPLAY_ID,
      );
      return stdoutWrite.mock.calls.map((call) => call[0]).join("");
    }

    test("lists every notable event, from one read of the recording", async () => {
      const { activity } = JSON.parse(await view({ activity: [] }));

      expect(activity).toHaveLength(8);
      expect(activity[0]).toEqual({
        timestampMs: START + 1000,
        label: "click",
        details: [],
        type: "click",
        target: "#item-1",
      });
      expect(activity[7]).toEqual({
        timestampMs: START + 65_000,
        label: "request",
        details: ["status=500", "duration=500ms"],
        type: "network",
        target: "GET /api/broken",
      });
      expect(getReplayRecordingSegmentsSpy).toHaveBeenCalledTimes(1);
    });

    test("lists every event of the given types", async () => {
      const { activity } = JSON.parse(await view({ activity: "network" }));

      expect(activity.map(({ target }: { target: string }) => target)).toEqual([
        "GET /api/broken",
        "GET /api/ok",
      ]);
    });

    test("shows when each event happened and what it acted on", async () => {
      const output = await view({ json: false, activity: ["network"] });

      expect(output).toMatch(
        /1m 5s · request · GET \/api\/broken · status=500/,
      );
      expect(output).not.toContain("#item-1");
    });

    test("keeps the first events without the flag", async () => {
      const parsed = JSON.parse(await view({}));

      expect(parsed.activity).toHaveLength(6);
      expect(parsed.activity[0]).toEqual({
        timestampMs: START + 1000,
        label: "ui.click",
        details: ["message=#item-1"],
      });
      expect(parsed).not.toHaveProperty("activityTypes");
    });

    test("names the types when the recording has no such events", async () => {
      expect(
        await view({ json: false, activity: ["input", "console"] }),
      ).toContain("No input, console events recorded.");

      getReplayRecordingSegmentsSpy.mockResolvedValue([
        [request(1, "/api/ok", 200)],
      ]);
      expect(await view({ json: false, activity: [] })).toContain(
        "No notable events recorded.",
      );
    });

    test("still shows the replay when the recording can't be loaded", async () => {
      getReplayRecordingSegmentsSpy.mockRejectedValue(
        new ApiError("Failed to fetch recording", 500),
      );

      const output = await view({ json: false, activity: [] });
      expect(output).toContain("Test User");
      expect(output).toContain("Could not load the recording.");
      expect(JSON.parse(await view({ activity: [] })).activity).toBeNull();
    });

    test("says so without the flag too, and keeps the JSON array", async () => {
      getReplayRecordingSegmentsSpy.mockRejectedValue(
        new ApiError("Failed to fetch recording", 500),
      );

      const output = await view({ json: false });
      expect(output).toContain("Could not load the recording.");
      expect(output).not.toContain("No activity events recorded.");
      expect(JSON.parse(await view({})).activity).toEqual([]);
    });

    test("rejects an unknown type with the valid ones", async () => {
      await expect(view({ activity: "click,scroll" })).rejects.toThrow(
        'Invalid activity type "scroll". Must be one of: navigation, click, input, console, network, other',
      );
    });
  });
});

describe("replayArguments", () => {
  const positional = replayArguments("view", () => "sentry replay view <id>");
  const context = { cwd: "/tmp" };
  const parse = (raw: string[]) =>
    applyBoundPositionals(raw, positional, context)[0] as ReplayArguments;

  test("parses the replay ID and target without resolving", () => {
    const target = parse(["test-org/cli", REPLAY_ID]);
    expect(target.parsed).toEqual({
      replayId: REPLAY_ID,
      target: { type: "explicit", org: "test-org", project: "cli" },
      baseUrl: undefined,
      warnings: [],
    });
  });

  test("rejects an invalid replay ID when parsing", () => {
    let error: unknown;
    try {
      parse(["not-hex"]);
    } catch (caught) {
      error = caught;
    }
    expect((error as ArgumentParseError).exception).toBeInstanceOf(
      ValidationError,
    );
  });

  test("applies a pasted URL's server when resolving, not when parsing", async () => {
    const target = parse([
      `https://sentry.example.com/organizations/acme/explore/replays/${REPLAY_ID}/`,
    ]);
    expect(target.parsed.baseUrl).toBe("https://sentry.example.com");
    // No account for this server: applying it throws HostScopeError
    await expect(target.resolved).rejects.toThrow(HostScopeError);
  });
});
