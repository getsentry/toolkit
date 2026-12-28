/**
 * Tests for the context lookups that JSON `--fields` adds to `issue view`
 * (Seer analysis, Sentry App links) and `event view` (suspect commit, code
 * location, agent conversations).
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../src/lib/api-client.js";
import { ApiError } from "../../src/lib/errors.js";
import {
  fetchEventContext,
  fetchIssueContext,
} from "../../src/lib/view-context.js";
import type { AutofixState } from "../../src/types/seer.js";
import type { SentryEvent } from "../../src/types/index.js";

const TRACE_ID = "c".repeat(32);

function sampleEvent(overrides: Partial<SentryEvent> = {}): SentryEvent {
  return {
    eventID: "a".repeat(32),
    projectID: "42",
    groupID: "12345",
    platform: "python",
    dateCreated: "2026-01-02T03:04:05Z",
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

const ISSUE_FIELDS = ["seer", "externalIssues"];
const EVENT_FIELDS = ["suspectCommit", "codeLocation", "agentConversations"];

describe("view context", () => {
  let getStacktraceLink: ReturnType<typeof vi.spyOn>;
  let listSpans: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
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

  test("fetches the issue's Seer analysis and Sentry App links", async () => {
    expect(await fetchIssueContext("test-org", "12345", ISSUE_FIELDS)).toEqual({
      seer: {
        status: "COMPLETED",
        rootCause: "The cache returns None on a miss",
        solution: "Check for a miss",
        failureReason: null,
      },
      externalIssues: [
        {
          serviceType: "linear",
          displayName: "ENG-42",
          webUrl: "https://linear.app/example/issue/ENG-42",
        },
      ],
    });
  });

  test("fetches the event's suspect commit, code location, and conversations", async () => {
    expect(
      await fetchEventContext("test-org", sampleEvent(), EVENT_FIELDS),
    ).toEqual({
      suspectCommit: {
        id: "0123456789abcdef0123",
        message: "Cache lookups\n\nLonger body",
        author: "Jane Doe",
        suspectCommitType: "via commit in release",
      },
      codeLocation: {
        repository: "example/app",
        path: "app/views.py",
        line: 10,
        url: "https://github.com/example/app/blob/main/app/views.py#L10",
      },
      agentConversations: [
        { conversationId: "conv-1", spanId: "s1" },
        { conversationId: "conv-2", spanId: "s3" },
      ],
    });
  });

  test("runs only the lookups --fields names, subfields included", async () => {
    expect(
      await fetchIssueContext("test-org", "12345", ["shortId", "seer.status"]),
    ).toEqual({ seer: expect.objectContaining({ status: "COMPLETED" }) });
    expect(apiClient.listAppIssueLinks).not.toHaveBeenCalled();

    expect(
      await fetchEventContext("test-org", sampleEvent(), ["codeLocation"]),
    ).toEqual({ codeLocation: expect.objectContaining({ line: 10 }) });
    expect(apiClient.getEventCommitters).not.toHaveBeenCalled();
    expect(listSpans).not.toHaveBeenCalled();
  });

  test("makes no request without --fields", async () => {
    expect(await fetchIssueContext("test-org", "12345", undefined)).toEqual({});
    expect(
      await fetchEventContext("test-org", sampleEvent(), undefined),
    ).toEqual({});

    expect(apiClient.getAutofixState).not.toHaveBeenCalled();
    expect(apiClient.listAppIssueLinks).not.toHaveBeenCalled();
    expect(apiClient.getEventCommitters).not.toHaveBeenCalled();
    expect(getStacktraceLink).not.toHaveBeenCalled();
    expect(listSpans).not.toHaveBeenCalled();
  });

  test("looks up the last in-app frame and searches only the event's trace", async () => {
    await fetchEventContext("test-org", sampleEvent(), EVENT_FIELDS);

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
    const event = sampleEvent({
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
    });

    const { codeLocation } = await fetchEventContext("test-org", event, [
      "codeLocation",
    ]);

    expect(getStacktraceLink).not.toHaveBeenCalled();
    expect(codeLocation).toEqual({
      repository: "example/dotnet",
      path: "src/app.cs",
      line: 3,
      url: "https://github.com/example/dotnet/blob/abc/src/app.cs#L3",
    });
  });

  test("gives a requested field null or [] when its lookup fails", async () => {
    vi.mocked(apiClient.getAutofixState).mockRejectedValue(new Error("boom"));
    vi.mocked(apiClient.listAppIssueLinks).mockRejectedValue(new Error("boom"));
    vi.mocked(apiClient.getEventCommitters).mockRejectedValue(
      new ApiError("No committers found", 404),
    );
    getStacktraceLink.mockRejectedValue(new Error("boom"));
    listSpans.mockRejectedValue(new Error("boom"));

    expect(await fetchIssueContext("test-org", "12345", ISSUE_FIELDS)).toEqual({
      seer: null,
      externalIssues: [],
    });
    expect(
      await fetchEventContext("test-org", sampleEvent(), EVENT_FIELDS),
    ).toEqual({
      suspectCommit: null,
      codeLocation: null,
      agentConversations: [],
    });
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

      const pending = fetchIssueContext("test-org", "12345", ISSUE_FIELDS);
      await vi.advanceTimersByTimeAsync(3000);
      const context = await pending;

      expect(context.seer).toBeNull();
      expect(context.externalIssues).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
