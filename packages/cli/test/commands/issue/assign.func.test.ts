/**
 * Tests for the `issue assign`, `issue unassign`, and `issue prioritize`
 * func() bodies, and the `--reason` comment that every issue-changing
 * command shares (`status-update.ts`).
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

import {
  assignCommand,
  unassignCommand,
} from "../../../src/commands/issue/assign.js";
import { prioritizeCommand } from "../../../src/commands/issue/prioritize.js";
import { unresolveCommand } from "../../../src/commands/issue/unresolve.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as issueUtils from "../../../src/commands/issue/utils.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
import { ApiError } from "../../../src/lib/errors.js";
import type { SentryIssue, Writer } from "../../../src/types/index.js";
import { loadCommand } from "../../helpers.js";

function makeIssue(overrides?: Partial<SentryIssue>): SentryIssue {
  return {
    id: "123456789",
    shortId: "CLI-G5",
    title: "TypeError: boom",
    status: "unresolved",
    permalink: "https://sentry.io/organizations/test-org/issues/123456789/",
    project: { id: "456", slug: "test-project", name: "Test Project" },
    ...overrides,
  } as SentryIssue;
}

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

let resolveIssueSpy: MockInstance<(typeof issueUtils)["resolveIssue"]>;
let updateSpy: MockInstance<(typeof apiClient)["updateIssue"]>;
let noteSpy: MockInstance<(typeof apiClient)["createIssueNote"]>;

beforeEach(() => {
  resolveIssueSpy = vi
    .spyOn(issueUtils, "resolveIssue")
    .mockResolvedValue({ org: "test-org", issue: makeIssue() });
  updateSpy = vi.spyOn(apiClient, "updateIssue");
  noteSpy = vi.spyOn(apiClient, "createIssueNote");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("issue assign", () => {
  test("sends the assignee as typed", async () => {
    updateSpy.mockResolvedValue(
      makeIssue({ assignedTo: { id: "7", name: "Jane", type: "user" } }),
    );
    const { context, output } = createMockContext();
    const func = await loadCommand(assignCommand);
    await func.call(context, { json: true }, "CLI-G5", "jane@example.com");

    expect(updateSpy).toHaveBeenCalledWith(
      "123456789",
      { assignedTo: "jane@example.com" },
      { orgSlug: "test-org" },
    );
    expect(JSON.parse(output())).toMatchObject({
      shortId: "CLI-G5",
      assignedTo: { name: "Jane" },
    });
  });

  test("turns `@me` into the logged-in user's ID", async () => {
    vi.spyOn(apiClient, "getCurrentUser").mockResolvedValue({ id: "42" });
    updateSpy.mockResolvedValue(makeIssue());
    const { context } = createMockContext();
    const func = await loadCommand(assignCommand);
    await func.call(context, { json: true }, "CLI-G5", "@me");

    expect(updateSpy).toHaveBeenCalledWith(
      "123456789",
      { assignedTo: "user:42" },
      { orgSlug: "test-org" },
    );
  });

  test.each([
    [" ", "Pass an assignee"],
    ["@nobody", "Unknown assignee '@nobody'"],
  ])(
    "rejects the assignee %j before changing anything",
    async (assignee, message) => {
      const { context } = createMockContext();
      const func = await loadCommand(assignCommand);
      await expect(
        func.call(context, { json: true }, "CLI-G5", assignee),
      ).rejects.toThrow(message);
      expect(updateSpy).not.toHaveBeenCalled();
    },
  );

  test("asks for the assignee when only an issue is given", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(assignCommand);
    await expect(func.call(context, { json: true }, "CLI-G5")).rejects.toThrow(
      "Assignee",
    );
    expect(updateSpy).not.toHaveBeenCalled();
  });

  test("gives an array for several issues", async () => {
    updateSpy.mockResolvedValue(makeIssue());
    const { context, output } = createMockContext();
    const func = await loadCommand(assignCommand);
    await func.call(context, { json: true }, "CLI-G5", "CLI-G6", "team:9");

    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(JSON.parse(output())).toHaveLength(2);
  });
});

describe("issue unassign", () => {
  test("clears the assignee", async () => {
    updateSpy.mockResolvedValue(makeIssue());
    const { context, output } = createMockContext();
    const func = await loadCommand(unassignCommand);
    await func.call(context, { json: false }, "CLI-G5");

    expect(updateSpy).toHaveBeenCalledWith(
      "123456789",
      { assignedTo: "" },
      { orgSlug: "test-org" },
    );
    expect(output()).toContain("Unassigned");
  });
});

describe("issue prioritize", () => {
  test("sets the priority", async () => {
    updateSpy.mockResolvedValue(makeIssue({ priority: "high" }));
    const { context, output } = createMockContext();
    const func = await loadCommand(prioritizeCommand);
    await func.call(context, { json: false }, "CLI-G5", "HIGH");

    expect(updateSpy).toHaveBeenCalledWith(
      "123456789",
      { priority: "high" },
      { orgSlug: "test-org" },
    );
    expect(output()).toContain("Priority set to high");
  });

  test("rejects an unknown priority before changing anything", async () => {
    const { context } = createMockContext();
    const func = await loadCommand(prioritizeCommand);
    await expect(
      func.call(context, { json: true }, "CLI-G5", "urgent"),
    ).rejects.toThrow("Unknown priority 'urgent'");
    expect(updateSpy).not.toHaveBeenCalled();
  });
});

describe("--reason", () => {
  test("posts the reason as a comment after the change", async () => {
    updateSpy.mockResolvedValue(makeIssue({ priority: "low" }));
    noteSpy.mockResolvedValue({ id: "1", type: "note" });
    const { context, output } = createMockContext();
    const func = await loadCommand(prioritizeCommand);
    await func.call(
      context,
      { json: true, reason: "Only on a beta build" },
      "CLI-G5",
      "low",
    );

    expect(noteSpy).toHaveBeenCalledWith(
      "test-org",
      "123456789",
      "Only on a beta build",
    );
    expect(JSON.parse(output())).toMatchObject({
      priority: "low",
      reasonComment: {
        status: "posted",
        text: "Only on a beta build",
        error: null,
      },
    });
  });

  test("reports a comment the user already posted as already present", async () => {
    vi.spyOn(apiClient, "updateIssueStatus").mockResolvedValue(makeIssue());
    noteSpy.mockRejectedValue(
      new ApiError(
        "API request failed: 400",
        400,
        "You have already posted that comment.",
      ),
    );
    const { context, output } = createMockContext();
    const func = await loadCommand(unresolveCommand);
    await func.call(context, { json: true, reason: "Again" }, "CLI-G5");

    expect(JSON.parse(output())).toMatchObject({
      reasonComment: { status: "already_present" },
    });
  });

  test("keeps the change when the comment fails", async () => {
    updateSpy.mockResolvedValue(makeIssue());
    noteSpy.mockRejectedValue(new ApiError("Forbidden", 403, "No access"));
    const { context, output } = createMockContext();
    const func = await loadCommand(unassignCommand);
    await func.call(context, { json: false, reason: "Rotating" }, "CLI-G5");

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(output()).toContain("Unassigned");
    expect(output()).toContain("Comment not posted");
  });

  test("posts nothing without a reason", async () => {
    updateSpy.mockResolvedValue(makeIssue());
    const { context, output } = createMockContext();
    const func = await loadCommand(unassignCommand);
    await func.call(context, { json: true }, "CLI-G5");

    expect(noteSpy).not.toHaveBeenCalled();
    expect(JSON.parse(output())).not.toHaveProperty("reasonComment");
  });

  test("does not post when the change failed", async () => {
    resolveIssueSpy.mockResolvedValue({ org: "test-org", issue: makeIssue() });
    updateSpy.mockRejectedValue(new ApiError("Bad", 400, "Invalid actor"));
    const { context } = createMockContext();
    const func = await loadCommand(assignCommand);
    await expect(
      func.call(context, { json: true, reason: "x" }, "CLI-G5", "nobody"),
    ).rejects.toBeInstanceOf(ApiError);
    expect(noteSpy).not.toHaveBeenCalled();
  });
});
