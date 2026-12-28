/**
 * Tests for the `issue comment` func() body, and the hand-written notes
 * request it sends.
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

import { commentCommand } from "../../../src/commands/issue/comment.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as issueUtils from "../../../src/commands/issue/utils.js";
import {
  createIssueNote,
  isDuplicateNoteError,
} from "../../../src/lib/api/issue-notes.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
import { ApiError } from "../../../src/lib/errors.js";
import type { SentryIssue, Writer } from "../../../src/types/index.js";
import { loadCommand, mockFetch, useTestConfigDir } from "../../helpers.js";

useTestConfigDir("issue-comment-");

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
    output: () => stdoutWrite.mock.calls.map((c) => String(c[0])).join(""),
  };
}

let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  setAuthToken("test-token");
  setOrgRegion("test-org", DEFAULT_SENTRY_URL);
  vi.spyOn(issueUtils, "resolveIssue").mockResolvedValue({
    org: "test-org",
    issue: ISSUE,
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("issue comment", () => {
  test("posts the text to the issue's notes and emits the note", async () => {
    const requests: Request[] = [];
    globalThis.fetch = mockFetch(async (input, init) => {
      const request = new Request(input, init);
      requests.push(request.clone());
      return Response.json(
        {
          id: "activity-991",
          commentId: "991",
          type: "note",
          dateCreated: "2026-12-08T10:00:00Z",
          data: { text: "Started after 2.4.0" },
          user: { id: "7", name: "Jane", email: "jane@example.com" },
        },
        { status: 201 },
      );
    });

    const { context, output } = createMockContext();
    const func = await loadCommand(commentCommand);
    // Unquoted words, as the shell passes `issue comment CLI-G5 Started after 2.4.0`
    await func.call(
      context,
      { json: true },
      "CLI-G5",
      "Started",
      "after",
      "2.4.0",
    );

    const [request] = requests;
    expect(request?.method).toBe("POST");
    expect(new URL(request?.url ?? "").pathname).toBe(
      "/api/0/organizations/test-org/issues/123456789/notes/",
    );
    expect(await request?.json()).toEqual({ text: "Started after 2.4.0" });
    expect(JSON.parse(output())).toEqual({
      org: "test-org",
      issueId: "123456789",
      shortId: "CLI-G5",
      permalink: ISSUE.permalink,
      note: {
        id: "991",
        text: "Started after 2.4.0",
        author: "Jane",
        dateCreated: "2026-12-08T10:00:00Z",
      },
    });
  });

  test("rejects an empty comment before resolving the issue", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(commentCommand);
    await expect(
      func.call(context, { json: true }, "CLI-G5", "   "),
    ).rejects.toThrow("The comment is empty.");
    expect(issueUtils.resolveIssue).not.toHaveBeenCalled();
  });

  test("asks for the comment when only an issue is given", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(commentCommand);
    await expect(func.call(context, { json: true }, "CLI-G5")).rejects.toThrow(
      "Comment text",
    );
    expect(issueUtils.resolveIssue).not.toHaveBeenCalled();
  });
});

describe("isDuplicateNoteError", () => {
  test("matches Sentry's refusal of a repeated note", () => {
    expect(
      isDuplicateNoteError(
        new ApiError("failed", 400, "You have already posted that comment."),
      ),
    ).toBe(true);
  });

  test("matches the 400 the notes endpoint returns for a repeated note", async () => {
    globalThis.fetch = mockFetch(async () =>
      Response.json(
        { detail: "You have already posted that comment." },
        { status: 400 },
      ),
    );
    const error = await createIssueNote("test-org", "123456789", "Again").catch(
      (caught: unknown) => caught,
    );
    expect(isDuplicateNoteError(error)).toBe(true);
  });

  test("ignores other errors", () => {
    expect(isDuplicateNoteError(new ApiError("failed", 400, "Bad"))).toBe(
      false,
    );
    expect(isDuplicateNoteError(new Error("already posted"))).toBe(false);
  });
});
