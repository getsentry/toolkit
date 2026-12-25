/**
 * Tests for the issue view command's replay integration and multi-id fetch.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../../src/commands/issue/utils.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../src/commands/issue/utils.js")
    >();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as issueUtils from "../../../src/commands/issue/utils.js";
import {
  fetchMultipleIssueViews,
  MAX_WEB_ISSUES,
  viewCommand,
} from "../../../src/commands/issue/view.js";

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

vi.mock("../../../src/lib/region.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/region.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as region from "../../../src/lib/region.js";
import { ContextError } from "../../../src/lib/errors.js";
import {
  type IssueArgument,
  parseIssueArgument,
} from "../../../src/lib/issue-arguments.js";
import type { SentryEvent, SentryIssue } from "../../../src/types/index.js";
import { loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

const REPLAY_ID = "346789a703f6454384f1de473b8b9fcc";
const SECOND_REPLAY_ID = "aaaaaaaa03f6454384f1de473b8b9fcc";
const DASHED_REPLAY_ID = `${REPLAY_ID.slice(0, 8)}-${REPLAY_ID.slice(8, 12)}-${REPLAY_ID.slice(12, 16)}-${REPLAY_ID.slice(16, 20)}-${REPLAY_ID.slice(20)}`;

function sampleIssue(overrides: Partial<SentryIssue> = {}): SentryIssue {
  return {
    id: "12345",
    shortId: "CLI-123",
    title: "Replay-linked issue",
    permalink: "https://sentry.io/organizations/test-org/issues/12345/",
    ...overrides,
  };
}

function sampleEvent(overrides: Partial<SentryEvent> = {}): SentryEvent {
  return {
    eventID: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    title: "Latest event",
    tags: [{ key: "replay.id", value: REPLAY_ID }],
    ...overrides,
  };
}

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

const VIEW_FLAGS = {
  json: true,
  web: false,
  force: false,
  spans: 0,
  fresh: false,
} as const;

describe("issue view context", () => {
  beforeEach(() => {
    vi.spyOn(issueUtils, "resolveIssue").mockResolvedValue({
      org: "test-org",
      issue: sampleIssue(),
    });
    vi.spyOn(apiClient, "getLatestEvent").mockResolvedValue(sampleEvent());
    vi.spyOn(apiClient, "listReplayIdsForIssue").mockResolvedValue([]);
    vi.spyOn(apiClient, "getAutofixState").mockResolvedValue({
      status: "PROCESSING",
      steps: [],
    });
    vi.spyOn(apiClient, "listAppIssueLinks").mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function viewJson(flags: Record<string, unknown> = {}) {
    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, { ...VIEW_FLAGS, ...flags }, "CLI-123");
    return JSON.parse(stdoutWrite.mock.calls.map((call) => call[0]).join(""));
  }

  test("adds only the context that --fields names", async () => {
    const parsed = await viewJson({ fields: ["shortId", "seer"] });

    expect(parsed).toEqual({
      shortId: "CLI-123",
      seer: {
        status: "PROCESSING",
        rootCause: null,
        solution: null,
        failureReason: null,
      },
    });
    expect(apiClient.listAppIssueLinks).not.toHaveBeenCalled();
  });

  test("looks up no context without --fields", async () => {
    const parsed = await viewJson();

    expect(apiClient.getAutofixState).not.toHaveBeenCalled();
    expect(apiClient.listAppIssueLinks).not.toHaveBeenCalled();
    expect(parsed).not.toHaveProperty("seer");
    expect(parsed).not.toHaveProperty("externalIssues");
  });

  test("looks up no context in human output", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { ...VIEW_FLAGS, json: false, fields: ["seer"] },
      "CLI-123",
    );

    expect(apiClient.getAutofixState).not.toHaveBeenCalled();
  });
});

describe("issue view replay integration", () => {
  let resolveIssueSpy: ReturnType<typeof vi.spyOn>;
  let getLatestEventSpy: ReturnType<typeof vi.spyOn>;
  let listReplayIdsForIssueSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resolveIssueSpy = vi.spyOn(issueUtils, "resolveIssue");
    getLatestEventSpy = vi.spyOn(apiClient, "getLatestEvent");
    listReplayIdsForIssueSpy = vi.spyOn(apiClient, "listReplayIdsForIssue");
  });

  afterEach(() => {
    resolveIssueSpy.mockRestore();
    getLatestEventSpy.mockRestore();
    listReplayIdsForIssueSpy.mockRestore();
  });

  test("includes deduplicated replay IDs in JSON output", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: sampleIssue(),
    });
    getLatestEventSpy.mockResolvedValue(sampleEvent());
    listReplayIdsForIssueSpy.mockResolvedValue([
      DASHED_REPLAY_ID,
      SECOND_REPLAY_ID,
    ]);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, VIEW_FLAGS, "CLI-123");

    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.org).toBe("test-org");
    expect(parsed.replayIds).toEqual([REPLAY_ID, SECOND_REPLAY_ID]);
    expect(Array.isArray(parsed)).toBe(false);
  });

  test("renders additional related replays in human output", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: sampleIssue(),
    });
    getLatestEventSpy.mockResolvedValue(sampleEvent());
    listReplayIdsForIssueSpy.mockResolvedValue([REPLAY_ID, SECOND_REPLAY_ID]);

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: false, force: false, spans: 0, fresh: false },
      "CLI-123",
    );

    const output = stdoutWrite.mock.calls.map((call) => call[0]).join("");
    expect(output).toContain("Related Replays");
    expect(output).toContain(SECOND_REPLAY_ID);
    expect(output).toContain(`sentry replay view test-org/${SECOND_REPLAY_ID}`);
  });
});

describe("issue view chart tip", () => {
  const CLI_PROJECT = { id: "1", name: "CLI", slug: "cli", platform: null };

  let resolveIssueSpy: ReturnType<typeof vi.spyOn>;
  let getLatestEventSpy: ReturnType<typeof vi.spyOn>;
  let listReplayIdsForIssueSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resolveIssueSpy = vi.spyOn(issueUtils, "resolveIssue");
    getLatestEventSpy = vi
      .spyOn(apiClient, "getLatestEvent")
      .mockResolvedValue(sampleEvent({ tags: [] }));
    listReplayIdsForIssueSpy = vi
      .spyOn(apiClient, "listReplayIdsForIssue")
      .mockResolvedValue([]);
  });

  afterEach(() => {
    resolveIssueSpy.mockRestore();
    getLatestEventSpy.mockRestore();
    listReplayIdsForIssueSpy.mockRestore();
  });

  async function viewHint(issue: SentryIssue): Promise<string> {
    resolveIssueSpy.mockResolvedValue({ org: "test-org", issue });
    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, { ...VIEW_FLAGS, json: false }, "CLI-123");
    return context.stderr.write.mock.calls.map((call) => call[0]).join("");
  }

  test("points an error issue to its explore chart", async () => {
    const hint = await viewHint(
      sampleIssue({
        issueCategory: "error",
        project: CLI_PROJECT,
      }),
    );
    expect(hint).toContain(
      `event explore test-org/cli -q issue:CLI-123 -F "count()" -F "count_unique(user)" --period 14d --time-series 4h`,
    );
  });

  test("leaves the chart out for issues outside the errors dataset", async () => {
    const hint = await viewHint(
      sampleIssue({
        issueCategory: "performance",
        project: CLI_PROJECT,
      }),
    );
    expect(hint).toContain("issue explain CLI-123");
    expect(hint).not.toContain("explore");
  });
});

describe("issue view multiple IDs", () => {
  let resolveIssueSpy: ReturnType<typeof vi.spyOn>;
  let getLatestEventSpy: ReturnType<typeof vi.spyOn>;
  let listReplayIdsForIssueSpy: ReturnType<typeof vi.spyOn>;
  let openInBrowserSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resolveIssueSpy = vi.spyOn(issueUtils, "resolveIssue");
    getLatestEventSpy = vi
      .spyOn(apiClient, "getLatestEvent")
      .mockResolvedValue(sampleEvent());
    listReplayIdsForIssueSpy = vi
      .spyOn(apiClient, "listReplayIdsForIssue")
      .mockResolvedValue([]);
    openInBrowserSpy = vi
      .spyOn(browser, "openInBrowser")
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    resolveIssueSpy.mockRestore();
    getLatestEventSpy.mockRestore();
    listReplayIdsForIssueSpy.mockRestore();
    openInBrowserSpy.mockRestore();
  });

  test("returns a JSON array for space-separated issue IDs", async () => {
    resolveIssueSpy.mockImplementation(
      async (options: { issueArg: IssueArgument }) => ({
        org: "test-org",
        issue: sampleIssue({
          id: options.issueArg.text,
          shortId: options.issueArg.text,
          title: options.issueArg.text,
        }),
      }),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, VIEW_FLAGS, "IOS-1", "IOS-2");

    expect(resolveIssueSpy).toHaveBeenCalledTimes(2);
    const parsed = JSON.parse(
      stdoutWrite.mock.calls.map((call) => call[0]).join(""),
    );
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].shortId).toBe("IOS-1");
    expect(parsed[1].shortId).toBe("IOS-2");
  });

  test("expands newline-separated IDs from a single argument", async () => {
    resolveIssueSpy.mockImplementation(
      async (options: { issueArg: IssueArgument }) => ({
        org: "test-org",
        issue: sampleIssue({
          id: options.issueArg.text,
          shortId: options.issueArg.text,
        }),
      }),
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, VIEW_FLAGS, "IOS-1\nIOS-2\nIOS-3");

    expect(resolveIssueSpy).toHaveBeenCalledTimes(3);
    const parsed = JSON.parse(
      stdoutWrite.mock.calls.map((call) => call[0]).join(""),
    );
    expect(parsed.map((row: { shortId: string }) => row.shortId)).toEqual([
      "IOS-1",
      "IOS-2",
      "IOS-3",
    ]);
  });

  test("does not split a comma-separated positional into multiple IDs", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: sampleIssue({ shortId: "IOS-1,IOS-2" }),
    });

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, VIEW_FLAGS, "IOS-1,IOS-2");

    expect(resolveIssueSpy).toHaveBeenCalledTimes(1);
    expect(resolveIssueSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        issueArg: expect.objectContaining({ text: "IOS-1,IOS-2" }),
      }),
    );
  });

  test("keeps JSON as an array when some IDs fail", async () => {
    resolveIssueSpy.mockImplementation(
      async (options: { issueArg: IssueArgument }) => {
        if (options.issueArg.text === "MISSING") {
          throw new Error("not found");
        }
        return {
          org: "test-org",
          issue: sampleIssue({ shortId: options.issueArg.text }),
        };
      },
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(context, VIEW_FLAGS, "IOS-1", "MISSING");

    const parsed = JSON.parse(
      stdoutWrite.mock.calls.map((call) => call[0]).join(""),
    );
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].shortId).toBe("IOS-1");
  });

  test("throws when every requested issue fails", async () => {
    const error = new Error("not found");
    resolveIssueSpy.mockRejectedValue(error);

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await expect(func.call(context, VIEW_FLAGS, "IOS-1", "IOS-2")).rejects.toBe(
      error,
    );
  });

  test("fails to parse when no issue ID is provided", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await expect(func.call(context, VIEW_FLAGS)).rejects.toMatchObject({
      exception: expect.any(ContextError),
    });
    expect(resolveIssueSpy).not.toHaveBeenCalled();
  });

  test("--web opens every issue within the safety limit", async () => {
    resolveIssueSpy.mockImplementation(
      async (options: { issueArg: IssueArgument }) => ({
        org: "test-org",
        issue: sampleIssue({
          shortId: options.issueArg.text,
          permalink: `https://sentry.io/issues/${options.issueArg.text}/`,
        }),
      }),
    );

    const { context } = createMockContext();
    const func = await loadCommand(viewCommand);
    await func.call(
      context,
      { json: false, web: true, force: false, spans: 0, fresh: false },
      "IOS-1",
      "IOS-2",
    );

    expect(resolveIssueSpy).toHaveBeenCalledTimes(2);
    expect(openInBrowserSpy).toHaveBeenNthCalledWith(
      1,
      "https://sentry.io/issues/IOS-1/",
      "issue",
    );
    expect(openInBrowserSpy).toHaveBeenNthCalledWith(
      2,
      "https://sentry.io/issues/IOS-2/",
      "issue",
    );
  });

  test("--web caps opened issues unless --force is passed", async () => {
    resolveIssueSpy.mockImplementation(
      async (options: { issueArg: IssueArgument }) => ({
        org: "test-org",
        issue: sampleIssue({ shortId: options.issueArg.text }),
      }),
    );
    const issueArgs = Array.from(
      { length: MAX_WEB_ISSUES + 2 },
      (_, index) => `IOS-${index + 1}`,
    );

    const func = await loadCommand(viewCommand);
    await func.call(
      createMockContext().context,
      { json: false, web: true, force: false, spans: 0, fresh: false },
      ...issueArgs,
    );
    expect(openInBrowserSpy).toHaveBeenCalledTimes(MAX_WEB_ISSUES);

    openInBrowserSpy.mockClear();
    resolveIssueSpy.mockClear();
    await func.call(
      createMockContext().context,
      { json: false, web: true, force: true, spans: 0, fresh: false },
      ...issueArgs,
    );
    expect(openInBrowserSpy).toHaveBeenCalledTimes(issueArgs.length);
  });
});

describe("fetchMultipleIssueViews", () => {
  let resolveIssueSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resolveIssueSpy = vi.spyOn(issueUtils, "resolveIssue");
    vi.spyOn(apiClient, "getLatestEvent").mockResolvedValue(sampleEvent());
    vi.spyOn(apiClient, "listReplayIdsForIssue").mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("fetches multiple issues in parallel", async () => {
    resolveIssueSpy.mockImplementation(
      async (options: { issueArg: IssueArgument }) => ({
        org: "test-org",
        issue: sampleIssue({ shortId: options.issueArg.text }),
      }),
    );

    const result = await fetchMultipleIssueViews({
      issueArgs: ["IOS-1", "IOS-2"].map(parseIssueArgument),
      cwd: "/tmp",
      spans: 0,
    });
    expect(result).toHaveLength(2);
    expect(result[0]?.issue.shortId).toBe("IOS-1");
    expect(result[1]?.issue.shortId).toBe("IOS-2");
  });

  test("warns on individual failures and continues", async () => {
    resolveIssueSpy.mockImplementation(
      async (options: { issueArg: IssueArgument }) => {
        if (options.issueArg.text === "IOS-2") {
          throw new Error("not found");
        }
        return {
          org: "test-org",
          issue: sampleIssue({ shortId: options.issueArg.text }),
        };
      },
    );

    const result = await fetchMultipleIssueViews({
      issueArgs: ["IOS-1", "IOS-2"].map(parseIssueArgument),
      cwd: "/tmp",
      spans: 0,
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.issue.shortId).toBe("IOS-1");
  });

  test("re-throws the primary error when all fetches fail", async () => {
    const error = new Error("primary failed");
    resolveIssueSpy.mockRejectedValue(error);

    await expect(
      fetchMultipleIssueViews({
        issueArgs: ["IOS-1", "IOS-2"].map(parseIssueArgument),
        cwd: "/tmp",
        spans: 0,
      }),
    ).rejects.toBe(error);
  });
});

describe("issue view org/numeric prefetch", () => {
  let resolveIssueSpy: ReturnType<typeof vi.spyOn>;
  let getLatestEventSpy: ReturnType<typeof vi.spyOn>;
  let listReplayIdsForIssueSpy: ReturnType<typeof vi.spyOn>;
  let getDetailedTraceSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    resolveIssueSpy = vi.spyOn(issueUtils, "resolveIssue");
    getLatestEventSpy = vi
      .spyOn(apiClient, "getLatestEvent")
      .mockResolvedValue(
        sampleEvent({ contexts: { trace: { trace_id: "a".repeat(32) } } }),
      );
    listReplayIdsForIssueSpy = vi
      .spyOn(apiClient, "listReplayIdsForIssue")
      .mockResolvedValue([SECOND_REPLAY_ID]);
    getDetailedTraceSpy = vi
      .spyOn(apiClient, "getDetailedTrace")
      .mockResolvedValue([]);
    vi.spyOn(region, "resolveEffectiveOrg").mockImplementation(
      async (org: string) => org,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("fetches latest event, replays, and trace while the issue is still loading", async () => {
    let releaseIssue: (() => void) | undefined;
    resolveIssueSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseIssue = () =>
            resolve({ org: "test-org", issue: sampleIssue() });
        }),
    );

    const pending = fetchMultipleIssueViews({
      issueArgs: [parseIssueArgument("test-org/12345")],
      cwd: "/tmp",
      spans: 3,
    });

    await vi.waitFor(() => {
      expect(resolveIssueSpy).toHaveBeenCalled();
      expect(getDetailedTraceSpy).toHaveBeenCalled();
    });
    expect(getLatestEventSpy).toHaveBeenCalledWith("test-org", "12345");
    expect(listReplayIdsForIssueSpy).toHaveBeenCalledWith("test-org", "12345");

    releaseIssue?.();
    const [view] = await pending;

    expect(getLatestEventSpy).toHaveBeenCalledTimes(1);
    expect(listReplayIdsForIssueSpy).toHaveBeenCalledTimes(1);
    expect(getDetailedTraceSpy).toHaveBeenCalledTimes(1);
    expect(view?.event?.eventID).toBe(sampleEvent().eventID);
    expect(view?.replayIds).toEqual([REPLAY_ID, SECOND_REPLAY_ID]);
    expect(view?.trace?.traceId).toBe("a".repeat(32));
  });

  test("refetches details when the issue resolves to a different ID", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: sampleIssue({ id: "67890" }),
    });

    const [view] = await fetchMultipleIssueViews({
      issueArgs: [parseIssueArgument("test-org/12345")],
      cwd: "/tmp",
      spans: 0,
    });

    expect(getLatestEventSpy).toHaveBeenCalledWith("test-org", "12345");
    expect(getLatestEventSpy).toHaveBeenLastCalledWith("test-org", "67890");
    expect(listReplayIdsForIssueSpy).toHaveBeenLastCalledWith(
      "test-org",
      "67890",
    );
    expect(view?.issue.id).toBe("67890");
  });

  test.each([
    ["short IDs", "CLI-123"],
    [
      "pasted URLs",
      "https://sentry.example.com/organizations/test-org/issues/12345/",
    ],
  ])("waits for the issue before fetching details for %s", async (_, arg) => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: sampleIssue(),
    });

    await fetchMultipleIssueViews({
      issueArgs: [parseIssueArgument(arg)],
      cwd: "/tmp",
      spans: 0,
    });

    expect(getLatestEventSpy).toHaveBeenCalledTimes(1);
    expect(resolveIssueSpy.mock.invocationCallOrder[0]).toBeLessThan(
      getLatestEventSpy.mock.invocationCallOrder[0] ?? 0,
    );
  });
});
