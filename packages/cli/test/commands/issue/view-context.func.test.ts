/**
 * Tests for the context `issue view` adds to an issue (Seer analysis, Sentry
 * App links, suspect commit, code location, agent conversations, packages)
 * and for picking an event with --event.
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

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as issueUtils from "../../../src/commands/issue/utils.js";
import { viewCommand } from "../../../src/commands/issue/view.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
import { ApiError, ValidationError } from "../../../src/lib/errors.js";
import type { AutofixState } from "../../../src/types/seer.js";
import type {
  SentryEvent,
  SentryIssue,
  Writer,
} from "../../../src/types/index.js";
import { loadCommand } from "../../helpers.js";

const EVENT_ID = "b".repeat(32);
const TRACE_ID = "c".repeat(32);

const ISSUE: SentryIssue = {
  id: "12345",
  shortId: "CLI-123",
  title: "TypeError: x is undefined",
  permalink: "https://sentry.io/organizations/test-org/issues/12345/",
};

function sampleEvent(overrides: Partial<SentryEvent> = {}): SentryEvent {
  return {
    eventID: "a".repeat(32),
    projectID: "42",
    groupID: "12345",
    platform: "python",
    dateCreated: "2026-01-02T03:04:05Z",
    packages: { django: "5.1.0", requests: null },
    contexts: { trace: { trace_id: TRACE_ID } },
    entries: [
      {
        type: "exception",
        data: {
          values: [
            {
              type: "TypeError",
              stacktrace: {
                frames: [
                  { filename: "app/views.py", lineNo: 10, inApp: true },
                  { filename: "lib/site.py", lineNo: 99, inApp: false },
                ],
              },
            },
          ],
        },
      },
    ],
    ...overrides,
  };
}

const AUTOFIX_STATE = {
  status: "COMPLETED",
  failure_reason: null,
  steps: [
    {
      id: "1",
      key: "root_cause_analysis",
      status: "COMPLETED",
      title: "Root cause",
      causes: [{ id: 0, description: "The cache returns None on a miss" }],
    },
    {
      id: "2",
      key: "solution",
      status: "COMPLETED",
      title: "Solution",
      artifacts: [
        {
          key: "solution",
          data: { one_line_summary: "Check for a miss", steps: [] },
        },
      ],
    },
  ],
} as unknown as AutofixState;

function createContext() {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
    },
    output: () => stdoutWrite.mock.calls.map((call) => call[0]).join(""),
  };
}

const FLAGS = {
  json: true,
  web: false,
  force: false,
  spans: 0,
  fresh: false,
} as const;

async function run(flags: Record<string, unknown>, ...issues: string[]) {
  const { context, output } = createContext();
  const func = await loadCommand(viewCommand);
  await func.call(context, { ...FLAGS, ...flags }, ...issues);
  return output();
}

describe("issue view context", () => {
  let getLatestEvent: ReturnType<typeof vi.spyOn>;
  let getIssueEvent: ReturnType<typeof vi.spyOn>;
  let getStacktraceLink: ReturnType<typeof vi.spyOn>;
  let listSpans: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(issueUtils, "resolveIssue").mockResolvedValue({
      org: "test-org",
      issue: ISSUE,
    });
    getLatestEvent = vi
      .spyOn(apiClient, "getLatestEvent")
      .mockResolvedValue(sampleEvent());
    getIssueEvent = vi
      .spyOn(apiClient, "getIssueEvent")
      .mockResolvedValue(sampleEvent({ eventID: EVENT_ID }));
    vi.spyOn(apiClient, "listReplayIdsForIssue").mockResolvedValue([]);
    vi.spyOn(apiClient, "getAutofixState").mockResolvedValue(AUTOFIX_STATE);
    vi.spyOn(apiClient, "listAppIssueLinks").mockResolvedValue([
      {
        id: "7",
        issueId: "12345",
        serviceType: "linear",
        displayName: "ENG-42",
        webUrl: "https://linear.app/example/issue/ENG-42",
      },
    ]);
    vi.spyOn(apiClient, "getEventCommitters").mockResolvedValue([
      {
        author: { name: "Jane Doe", email: "jane@example.com" },
        commits: [
          {
            id: "0123456789abcdef0123",
            message: "Cache lookups\n\nLonger body",
            suspectCommitType: "via commit in release",
          },
        ],
      },
    ]);
    getStacktraceLink = vi
      .spyOn(apiClient, "getStacktraceLink")
      .mockResolvedValue({
        sourceUrl: "https://github.com/example/app/blob/main/app/views.py#L10",
        sourcePath: "app/views.py",
        error: null,
        config: { repoName: "example/app" },
      } as Awaited<ReturnType<typeof apiClient.getStacktraceLink>>);
    listSpans = vi.spyOn(apiClient, "listSpans").mockResolvedValue({
      data: [
        { id: "s1", "gen_ai.conversation.id": "conv-1" },
        { id: "s2", "gen_ai.conversation.id": "conv-1" },
        { id: "s3", "gen_ai.conversation.id": "conv-2" },
      ],
    } as unknown as Awaited<ReturnType<typeof apiClient.listSpans>>);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("adds Seer, links, commit, code location, and conversations to JSON", async () => {
    const parsed = JSON.parse(await run({}, "CLI-123"));

    expect(parsed.seer).toEqual({
      status: "COMPLETED",
      rootCause: "The cache returns None on a miss",
      solution: "Check for a miss",
      failureReason: null,
    });
    expect(parsed.externalIssues).toEqual([
      {
        serviceType: "linear",
        displayName: "ENG-42",
        webUrl: "https://linear.app/example/issue/ENG-42",
      },
    ]);
    expect(parsed.suspectCommit).toEqual({
      id: "0123456789abcdef0123",
      message: "Cache lookups\n\nLonger body",
      author: "Jane Doe",
      suspectCommitType: "via commit in release",
    });
    expect(parsed.codeLocation).toEqual({
      repository: "example/app",
      path: "app/views.py",
      line: 10,
      url: "https://github.com/example/app/blob/main/app/views.py#L10",
    });
    expect(parsed.agentConversations).toEqual([
      { conversationId: "conv-1", spanId: "s1" },
      { conversationId: "conv-2", spanId: "s3" },
    ]);
    expect(parsed.packages).toBeNull();
  });

  test("looks up the last in-app frame and searches only the event's trace", async () => {
    await run({}, "CLI-123");

    expect(getStacktraceLink).toHaveBeenCalledWith(
      "test-org",
      "42",
      expect.objectContaining({
        file: "app/views.py",
        lineNo: "10",
        platform: "python",
        groupId: "12345",
      }),
      expect.any(AbortSignal),
    );
    expect(listSpans).toHaveBeenCalledWith(
      "test-org",
      "",
      expect.objectContaining({
        allProjects: true,
        query: `trace:${TRACE_ID} has:gen_ai.conversation.id`,
        start: "2026-01-01T03:04:05.000Z",
        end: "2026-01-03T03:04:05.000Z",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  test("uses a GitHub link the SDK embedded in the frame without a lookup", async () => {
    getLatestEvent.mockResolvedValue(
      sampleEvent({
        entries: [
          {
            type: "exception",
            data: {
              values: [
                {
                  stacktrace: {
                    frames: [
                      {
                        filename: "src/app.cs",
                        lineNo: 3,
                        inApp: true,
                        sourceLink:
                          "https://github.com/example/dotnet/blob/abc/src/app.cs#L3",
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      }),
    );

    const parsed = JSON.parse(await run({}, "CLI-123"));

    expect(getStacktraceLink).not.toHaveBeenCalled();
    expect(parsed.codeLocation).toEqual({
      repository: "example/dotnet",
      path: "src/app.cs",
      line: 3,
      url: "https://github.com/example/dotnet/blob/abc/src/app.cs#L3",
    });
  });

  test("leaves out context whose lookup fails and still prints the issue", async () => {
    vi.mocked(apiClient.getAutofixState).mockRejectedValue(new Error("boom"));
    vi.mocked(apiClient.listAppIssueLinks).mockRejectedValue(new Error("boom"));
    vi.mocked(apiClient.getEventCommitters).mockRejectedValue(
      new ApiError("No committers found", 404),
    );
    getStacktraceLink.mockRejectedValue(new Error("boom"));
    listSpans.mockRejectedValue(new Error("boom"));

    const parsed = JSON.parse(await run({}, "CLI-123"));

    expect(parsed.shortId).toBe("CLI-123");
    expect(parsed.seer).toBeNull();
    expect(parsed.externalIssues).toEqual([]);
    expect(parsed.suspectCommit).toBeNull();
    expect(parsed.codeLocation).toBeNull();
    expect(parsed.agentConversations).toEqual([]);
  });

  test("gives up on a lookup that outlives its deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      vi.mocked(apiClient.getAutofixState).mockImplementation(
        (_org, _issue, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      );

      const pending = run({}, "CLI-123");
      await vi.advanceTimersByTimeAsync(3000);
      const parsed = JSON.parse(await pending);

      expect(parsed.seer).toBeNull();
      expect(parsed.suspectCommit).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("renders the context in human output", async () => {
    const output = await run({ json: false }, "CLI-123");

    expect(output).toContain("Context");
    expect(output).toContain("The cache returns None on a miss");
    expect(output).toContain("0123456789ab");
    expect(output).toContain("Cache lookups");
    expect(output).not.toContain("Longer body");
    expect(output).toContain("example/app app/views.py:10");
    expect(output).toContain("ENG-42");
    expect(output).toContain("Agent Conversations");
    expect(output).toContain("sentry agent-conversation view test-org/conv-1");
  });

  test("--event shows that event instead of the latest one", async () => {
    const output = await run({ json: false, event: EVENT_ID }, "CLI-123");

    expect(getIssueEvent).toHaveBeenCalledWith("test-org", "12345", EVENT_ID);
    expect(getLatestEvent).not.toHaveBeenCalled();
    expect(apiClient.getEventCommitters).toHaveBeenCalledWith(
      "test-org",
      "42",
      EVENT_ID,
      expect.any(AbortSignal),
    );
    expect(output).not.toContain("Latest Event");
  });

  test("--event fails when the event does not belong to the issue", async () => {
    getIssueEvent.mockRejectedValue(new ApiError("Event not found", 404));

    await expect(run({ event: EVENT_ID }, "CLI-123")).rejects.toThrow(
      "Event not found",
    );
  });

  test("--event rejects more than one issue", async () => {
    await expect(
      run({ event: EVENT_ID }, "CLI-123", "CLI-456"),
    ).rejects.toThrow(ValidationError);
  });

  test("--package reports the event's version of each named package", async () => {
    const parsed = JSON.parse(
      await run({ package: ["django", "requests", "flask"] }, "CLI-123"),
    );

    expect(parsed.packages).toEqual({
      django: "5.1.0",
      requests: null,
      flask: null,
    });
  });
});
