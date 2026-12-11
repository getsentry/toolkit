/**
 * Tests for `issue activity` and `issue user-reports`: the requests they
 * send and how they map Sentry's activity and user report payloads.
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

import { activityCommand } from "../../../src/commands/issue/activity.js";
import { userReportsCommand } from "../../../src/commands/issue/user-reports.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as issueUtils from "../../../src/commands/issue/utils.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import type { SentryIssue, Writer } from "../../../src/types/index.js";
import { loadCommand, mockFetch, useTestConfigDir } from "../../helpers.js";

useTestConfigDir("issue-activity-");

const ISSUE = {
  id: "123456789",
  shortId: "CLI-G5",
  title: "TypeError: boom",
  permalink: "https://sentry.io/organizations/test-org/issues/123456789/",
  project: { id: "456", slug: "test-project", name: "Test Project" },
} as SentryIssue;

function createMockContext() {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
    },
    json: () =>
      JSON.parse(stdoutWrite.mock.calls.map((c) => String(c[0])).join("")),
  };
}

/** Serves `body` (with `headers`) and records each request URL. */
function serve(body: unknown, headers: Record<string, string> = {}) {
  const urls: URL[] = [];
  globalThis.fetch = mockFetch(async (input, init) => {
    urls.push(new URL(new Request(input, init).url));
    return Response.json(body, { headers });
  });
  return urls;
}

const ACTIVITY = [
  {
    id: "10",
    type: "note",
    source: "sentry-cli",
    dateCreated: "2026-12-08T10:00:00Z",
    user: { id: "7", name: "Jane", email: "jane@example.com" },
    data: { text: "Started after 2.4.0" },
  },
  {
    id: "9",
    type: "assigned",
    dateCreated: "2026-12-08T09:00:00Z",
    user: { id: "7", name: "Jane" },
    data: {
      assignee: 7,
      assigneeType: "user",
      assigneeEmail: "jane@example.com",
      integration: "slack",
    },
  },
  {
    id: "8",
    type: "set_resolved_in_release",
    sentry_app: { name: "Deploy Bot", slug: "deploy-bot" },
    source: "api",
    data: { version: "2.4.1", shareToken: "secret" },
  },
  {
    id: "7",
    type: "set_resolved_in_commit",
    data: {
      commit: {
        id: "abc123",
        message: "fix: retry\n\nLong body",
        repository: { name: "getsentry/app" },
        author: { name: "Jane", email: "jane@example.com" },
      },
    },
  },
  {
    id: "6",
    type: "set_resolved_in_pull_request",
    data: { pullRequest: null },
  },
  {
    id: "5",
    type: "set_ignored",
    data: { ignoreDuration: 30, ignoreUntilEscalating: "yes" },
  },
  // A field with an unexpected shape reads as missing, not as a failure
  { id: "4", type: "set_regression", data: { version: { raw: "x" } } },
  { id: "0", type: "first_seen", data: { priority: "high" } },
];

beforeEach(() => {
  setAuthToken("test-token");
  setOrgRegion("test-org", DEFAULT_SENTRY_URL);
  vi.spyOn(issueUtils, "resolveIssue").mockResolvedValue({
    org: "test-org",
    issue: ISSUE,
  });
});

let originalFetch: typeof globalThis.fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("issue activity", () => {
  test("maps the known fields of each entry and nothing else", async () => {
    const urls = serve({ activity: ACTIVITY });
    const { context, json } = createMockContext();
    const func = await loadCommand(activityCommand);
    await func.call(
      context,
      { json: true, limit: 25, comments: false },
      "CLI-G5",
    );

    expect(urls[0]?.pathname).toBe(
      "/api/0/organizations/test-org/issues/123456789/activities/",
    );
    const output = json();
    expect(output).toMatchObject({
      org: "test-org",
      issueId: "123456789",
      shortId: "CLI-G5",
      permalink: ISSUE.permalink,
    });
    expect(output.activity).toEqual([
      {
        id: "10",
        type: "note",
        author: "Jane (via Sentry CLI)",
        dateCreated: "2026-12-08T10:00:00Z",
        commentId: null,
        text: "Started after 2.4.0",
      },
      {
        id: "9",
        type: "assigned",
        author: "Jane",
        dateCreated: "2026-12-08T09:00:00Z",
        commentId: null,
        text: null,
        assignee: {
          id: "7",
          type: "user",
          name: null,
          email: "jane@example.com",
        },
      },
      {
        id: "8",
        type: "set_resolved_in_release",
        author: "Deploy Bot",
        dateCreated: null,
        commentId: null,
        text: null,
        version: "2.4.1",
      },
      {
        id: "7",
        type: "set_resolved_in_commit",
        author: "system",
        dateCreated: null,
        commentId: null,
        text: null,
        commit: {
          id: "abc123",
          message: "fix: retry",
          repository: "getsentry/app",
          author: { name: "Jane", email: "jane@example.com" },
        },
      },
      {
        id: "6",
        type: "set_resolved_in_pull_request",
        author: "system",
        dateCreated: null,
        commentId: null,
        text: null,
        pullRequest: null,
      },
      {
        id: "5",
        type: "set_ignored",
        author: "system",
        dateCreated: null,
        commentId: null,
        text: null,
        ignore: { duration: 30 },
      },
      {
        id: "4",
        type: "set_regression",
        author: "system",
        dateCreated: null,
        commentId: null,
        text: null,
      },
      {
        id: "0",
        type: "first_seen",
        author: "system",
        dateCreated: null,
        commentId: null,
        text: null,
      },
    ]);
    expect(JSON.stringify(output)).not.toContain("secret");
  });

  test("keeps the newest --limit entries", async () => {
    serve({ activity: ACTIVITY });
    const { context, json } = createMockContext();
    const func = await loadCommand(activityCommand);
    await func.call(
      context,
      { json: true, limit: 2, comments: false },
      "CLI-G5",
    );

    expect(json().activity.map((entry: { id: string }) => entry.id)).toEqual([
      "10",
      "9",
    ]);
  });

  test("--comments lists the notes endpoint, a page of --limit", async () => {
    const urls = serve([ACTIVITY[0]]);
    const { context, json } = createMockContext();
    const func = await loadCommand(activityCommand);
    await func.call(
      context,
      { json: true, limit: 50, comments: true },
      "CLI-G5",
    );

    expect(urls[0]?.pathname).toBe(
      "/api/0/organizations/test-org/issues/123456789/notes/",
    );
    expect(urls[0]?.searchParams.get("per_page")).toBe("50");
    expect(json().activity).toHaveLength(1);
  });

  test("drops the null entries Sentry serializes for a failed item", async () => {
    serve({ activity: [null, ACTIVITY[0], null] });
    const { context, json } = createMockContext();
    const func = await loadCommand(activityCommand);
    await func.call(
      context,
      { json: true, limit: 25, comments: false },
      "CLI-G5",
    );

    expect(json().activity.map((entry: { id: string }) => entry.id)).toEqual([
      "10",
    ]);
  });

  test("--comments drops null notes", async () => {
    serve([null, ACTIVITY[0]]);
    const { context, json } = createMockContext();
    const func = await loadCommand(activityCommand);
    await func.call(
      context,
      { json: true, limit: 25, comments: true },
      "CLI-G5",
    );

    expect(json().activity).toHaveLength(1);
  });
});

describe("issue user-reports", () => {
  const REPORTS = [
    {
      id: "1",
      eventID: "aaaa1111bbbb2222cccc3333dddd4444",
      // Sentry fills a missing name from the email
      name: "jane@example.com",
      email: "",
      comments: "The checkout button did nothing",
      dateCreated: "2026-12-08T10:00:00Z",
      user: {
        id: "none",
        username: "jane",
        email: "jane@example.com",
        name: "Jane Doe",
        ipAddress: null,
      },
    },
    {
      id: "2",
      eventID: "eeee5555ffff6666aaaa7777bbbb8888",
      name: "Sam",
      email: "sam@example.com",
      comments: "Crashed on save",
      dateCreated: "2026-12-07T10:00:00Z",
      user: null,
    },
  ];

  test("maps each report, falling back to the event user", async () => {
    const urls = serve(REPORTS);
    const { context, json } = createMockContext();
    const func = await loadCommand(userReportsCommand);
    await func.call(context, { json: true, limit: 25 }, "CLI-G5");

    expect(urls[0]?.pathname).toBe(
      "/api/0/organizations/test-org/issues/123456789/user-feedback/",
    );
    expect(urls[0]?.searchParams.get("per_page")).toBe("25");
    expect(json()).toEqual({
      data: [
        {
          id: "1",
          eventId: "aaaa1111bbbb2222cccc3333dddd4444",
          name: "Jane Doe",
          email: "jane@example.com",
          comments: "The checkout button did nothing",
          dateCreated: "2026-12-08T10:00:00Z",
          user: {
            id: null,
            username: "jane",
            name: "Jane Doe",
            email: "jane@example.com",
            ipAddress: null,
          },
        },
        {
          id: "2",
          eventId: "eeee5555ffff6666aaaa7777bbbb8888",
          name: "Sam",
          email: "sam@example.com",
          comments: "Crashed on save",
          dateCreated: "2026-12-07T10:00:00Z",
          user: null,
        },
      ],
      hasMore: false,
      hasPrev: false,
    });
  });

  test("drops null reports", async () => {
    serve([REPORTS[1], null]);
    const { context, json } = createMockContext();
    const func = await loadCommand(userReportsCommand);
    await func.call(context, { json: true, limit: 25 }, "CLI-G5");

    expect(json().data.map((report: { id: string }) => report.id)).toEqual([
      "2",
    ]);
  });

  test("passes the next page's cursor on", async () => {
    serve(REPORTS, {
      link:
        '<https://sentry.io/api/0/x/?cursor=0:0:1>; rel="previous"; results="false"; cursor="0:0:1", ' +
        '<https://sentry.io/api/0/x/?cursor=0:25:0>; rel="next"; results="true"; cursor="0:25:0"',
    });
    const { context, json } = createMockContext();
    const func = await loadCommand(userReportsCommand);
    await func.call(context, { json: true, limit: 25 }, "CLI-G5");

    expect(json()).toMatchObject({ hasMore: true, nextCursor: "0:25:0" });
  });
});
