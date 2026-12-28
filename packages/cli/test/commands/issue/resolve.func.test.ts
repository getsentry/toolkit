/**
 * Issue Resolve Command Tests
 *
 * Tests for `sentry issue resolve` and `sentry issue unresolve` func() bodies.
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
import { resolveCommand } from "../../../src/commands/issue/resolve.js";

vi.mock(
  "../../../src/commands/issue/resolve-commit-spec.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../src/commands/issue/resolve-commit-spec.js")
      >();
    const { mockFunctionExports } = await import("../../mock-exports.js");
    return mockFunctionExports(actual);
  },
);

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as commitSpec from "../../../src/commands/issue/resolve-commit-spec.js";
import { unresolveCommand } from "../../../src/commands/issue/unresolve.js";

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

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
import { classifySilenced } from "../../../src/lib/error-reporting.js";
import {
  ApiError,
  ResolutionError,
  ValidationError,
} from "../../../src/lib/errors.js";
import type { SentryIssue } from "../../../src/types/sentry.js";
import { loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

function makeMockIssue(overrides?: Partial<SentryIssue>): SentryIssue {
  return {
    id: "123456789",
    shortId: "CLI-G5",
    title: "TypeError: boom",
    culprit: "handler",
    count: "10",
    userCount: 3,
    firstSeen: "2026-03-01T00:00:00Z",
    lastSeen: "2026-04-03T12:00:00Z",
    level: "error",
    status: "resolved",
    permalink: "https://sentry.io/organizations/test-org/issues/123456789/",
    project: { id: "456", slug: "test-project", name: "Test Project" },
    ...overrides,
  } as SentryIssue;
}

/** The text of an argument passed to `resolveIssue`. */
function issueText(issueArg: string | { readonly text: string }): string {
  return typeof issueArg === "string" ? issueArg : issueArg.text;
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

describe("resolveCommand.func()", () => {
  let resolveIssueSpy: MockInstance<(typeof issueUtils)["resolveIssue"]>;
  let updateSpy: MockInstance<(typeof apiClient)["updateIssueStatus"]>;

  beforeEach(() => {
    resolveIssueSpy = vi.spyOn(issueUtils, "resolveIssue");
    updateSpy = vi.spyOn(apiClient, "updateIssueStatus");
  });

  afterEach(() => {
    resolveIssueSpy.mockRestore();
    updateSpy.mockRestore();
  });

  test("resolves immediately when no --in spec is provided", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: makeMockIssue({ status: "unresolved" }),
    });
    updateSpy.mockResolvedValue(makeMockIssue({ status: "resolved" }));

    const { context } = createMockContext();
    const func = await loadCommand(resolveCommand);
    await func.call(context, { json: false }, "CLI-G5");

    expect(updateSpy).toHaveBeenCalledWith("123456789", "resolved", {
      statusDetails: undefined,
      orgSlug: "test-org",
    });
  });

  test("resolves --in <version> as inRelease", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: makeMockIssue(),
    });
    updateSpy.mockResolvedValue(makeMockIssue());

    const { context } = createMockContext();
    const func = await loadCommand(resolveCommand);
    await func.call(context, { json: false, in: "0.26.1" }, "CLI-G5");

    expect(updateSpy).toHaveBeenCalledWith("123456789", "resolved", {
      statusDetails: { inRelease: "0.26.1" },
      orgSlug: "test-org",
    });
  });

  test("resolves --in @next as inNextRelease", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: makeMockIssue(),
    });
    updateSpy.mockResolvedValue(makeMockIssue());

    const { context } = createMockContext();
    const func = await loadCommand(resolveCommand);
    await func.call(context, { json: false, in: "@next" }, "CLI-G5");

    expect(updateSpy).toHaveBeenCalledWith("123456789", "resolved", {
      statusDetails: { inNextRelease: true },
      orgSlug: "test-org",
    });
  });

  test("resolves --in @commit by delegating to resolveCommitSpec", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: makeMockIssue(),
    });
    updateSpy.mockResolvedValue(makeMockIssue());
    const commitSpy = vi
      .spyOn(commitSpec, "resolveCommitSpec")
      .mockResolvedValue({
        commit: "abc123def",
        repository: "getsentry/cli",
      });

    try {
      const { context } = createMockContext();
      const func = await loadCommand(resolveCommand);
      await func.call(context, { json: false, in: "@commit" }, "CLI-G5");

      expect(commitSpy).toHaveBeenCalledWith(
        { kind: "auto" },
        "test-org",
        "/tmp",
      );
      expect(updateSpy).toHaveBeenCalledWith("123456789", "resolved", {
        statusDetails: {
          inCommit: { commit: "abc123def", repository: "getsentry/cli" },
        },
        orgSlug: "test-org",
      });
    } finally {
      commitSpy.mockRestore();
    }
  });

  test("resolves --in @commit:<repo>@<sha> via explicit spec", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: makeMockIssue(),
    });
    updateSpy.mockResolvedValue(makeMockIssue());
    const commitSpy = vi
      .spyOn(commitSpec, "resolveCommitSpec")
      .mockResolvedValue({
        commit: "abc123",
        repository: "getsentry/cli",
      });

    try {
      const { context } = createMockContext();
      const func = await loadCommand(resolveCommand);
      await func.call(
        context,
        { json: false, in: "@commit:getsentry/cli@abc123" },
        "CLI-G5",
      );

      expect(commitSpy).toHaveBeenCalledWith(
        { kind: "explicit", repository: "getsentry/cli", commit: "abc123" },
        "test-org",
        "/tmp",
      );
      expect(updateSpy).toHaveBeenCalledWith("123456789", "resolved", {
        statusDetails: {
          inCommit: { commit: "abc123", repository: "getsentry/cli" },
        },
        orgSlug: "test-org",
      });
    } finally {
      commitSpy.mockRestore();
    }
  });

  test("JSON output includes resolved_in metadata", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: makeMockIssue(),
    });
    updateSpy.mockResolvedValue(makeMockIssue());

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(resolveCommand);
    await func.call(context, { json: true, in: "0.26.1" }, "CLI-G5");

    const output = stdoutWrite.mock.calls.map((c) => String(c[0])).join("");
    const parsed = JSON.parse(output) as Record<string, unknown>;
    expect(parsed["resolved_in"]).toEqual({ inRelease: "0.26.1" });
    expect(parsed["status"]).toBe("resolved");
    expect(parsed["shortId"]).toBe("CLI-G5");
  });

  test("JSON output omits resolved_in when immediate", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: makeMockIssue(),
    });
    updateSpy.mockResolvedValue(makeMockIssue());

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(resolveCommand);
    await func.call(context, { json: true }, "CLI-G5");

    const output = stdoutWrite.mock.calls.map((c) => String(c[0])).join("");
    const parsed = JSON.parse(output) as Record<string, unknown>;
    expect(parsed["resolved_in"]).toBeUndefined();
    expect(parsed["status"]).toBe("resolved");
  });

  test("resolves several issues, looking up an @commit once per org", async () => {
    resolveIssueSpy.mockImplementation(async ({ issueArg }) => {
      const shortId = issueText(issueArg);
      return {
        org: "test-org",
        issue: makeMockIssue({ id: `id-${shortId}`, shortId }),
      };
    });
    updateSpy.mockImplementation(async (id) =>
      makeMockIssue({ id, shortId: id.replace("id-", "") }),
    );
    const commitSpy = vi
      .spyOn(commitSpec, "resolveCommitSpec")
      .mockResolvedValue({ commit: "abc123", repository: "getsentry/cli" });

    try {
      const { context, stdoutWrite } = createMockContext();
      const func = await loadCommand(resolveCommand);
      await func.call(context, { json: true, in: "@commit" }, "CLI-A", "CLI-B");

      expect(commitSpy).toHaveBeenCalledTimes(1);
      expect(updateSpy).toHaveBeenCalledTimes(2);
      const output = stdoutWrite.mock.calls.map((c) => String(c[0])).join("");
      const parsed = JSON.parse(output) as Record<string, unknown>[];
      expect(parsed.map((issue) => issue["shortId"])).toEqual([
        "CLI-A",
        "CLI-B",
      ]);
      expect(parsed[1]?.["resolved_in"]).toEqual({
        inCommit: { commit: "abc123", repository: "getsentry/cli" },
      });
    } finally {
      commitSpy.mockRestore();
    }
  });

  test("resolves the issues it can find and warns about the rest", async () => {
    resolveIssueSpy.mockImplementation(async ({ issueArg }) => {
      if (issueText(issueArg) === "CLI-MISSING") {
        throw new Error("not found");
      }
      return { org: "test-org", issue: makeMockIssue() };
    });
    updateSpy.mockResolvedValue(makeMockIssue());

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(resolveCommand);
    await func.call(context, { json: true }, "CLI-G5", "CLI-MISSING");

    expect(updateSpy).toHaveBeenCalledTimes(1);
    const output = stdoutWrite.mock.calls.map((c) => String(c[0])).join("");
    const parsed = JSON.parse(output) as unknown[];
    expect(parsed).toHaveLength(1);
  });
});

describe("resolveCommand.func() 400s", () => {
  let resolveIssueSpy: MockInstance<(typeof issueUtils)["resolveIssue"]>;
  let updateSpy: MockInstance<(typeof apiClient)["updateIssueStatus"]>;

  beforeEach(() => {
    resolveIssueSpy = vi.spyOn(issueUtils, "resolveIssue");
    updateSpy = vi.spyOn(apiClient, "updateIssueStatus");
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: makeMockIssue({ status: "unresolved" }),
    });
  });

  afterEach(() => {
    resolveIssueSpy.mockRestore();
    updateSpy.mockRestore();
  });

  async function resolveWith(
    detail: string,
    flags: { in?: string },
    code?: string,
  ) {
    updateSpy.mockRejectedValue(
      new ApiError("Failed to update issue", 400, detail, undefined, { code }),
    );
    const { context } = createMockContext();
    const func = await loadCommand(resolveCommand);
    try {
      await func.call(context, { json: false, ...flags }, "CLI-G5");
    } catch (error) {
      return error;
    }
    throw new Error("expected issue resolve to fail");
  }

  test("a release Sentry doesn't know becomes a not-found error", async () => {
    const error = await resolveWith(
      '{"statusDetails":{"inRelease":["Unable to find a release with the given version."]}}',
      { in: "1.2.3" },
    );
    expect(error).toBeInstanceOf(ResolutionError);
    expect((error as Error).message).toContain(
      "Release '1.2.3' not found in organization 'test-org'",
    );
    expect(classifySilenced(error)).toBe("user_input_error");
  });

  test("--in @next without releases says the project has none", async () => {
    const error = await resolveWith(
      `{"statusDetails":{"inNextRelease":["No release data present in the system to form a basis for 'Next Release'"]}}`,
      { in: "@next" },
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain("has no releases");
    expect(classifySilenced(error)).toBe("user_validation");
  });

  test("an issue that can't be resolved by hand suggests archiving", async () => {
    const error = await resolveWith(
      "Cannot manually resolve one or more issues.",
      {},
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain("issue archive CLI-G5");
    expect(classifySilenced(error)).toBe("user_validation");
  });

  test("Sentry's error code wins over the message text", async () => {
    const error = await resolveWith(
      '{"statusDetails":{"inNextRelease":["Reworded message"]},"code":"no_releases"}',
      { in: "@next" },
      "no_releases",
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain("has no releases");
  });

  test("an unknown error code with no known message stays an ApiError", async () => {
    const error = await resolveWith(
      '{"statusDetails":{"inRelease":["Something new."]},"code":"something_new"}',
      { in: "1.2.3" },
      "something_new",
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(classifySilenced(error)).toBeNull();
  });

  test("any other 400 stays a reported ApiError", async () => {
    const error = await resolveWith('{"status":["Not a valid choice."]}', {});
    expect(error).toBeInstanceOf(ApiError);
    expect(classifySilenced(error)).toBeNull();
  });
});

describe("unresolveCommand.func()", () => {
  let resolveIssueSpy: MockInstance<(typeof issueUtils)["resolveIssue"]>;
  let updateSpy: MockInstance<(typeof apiClient)["updateIssueStatus"]>;

  beforeEach(() => {
    resolveIssueSpy = vi.spyOn(issueUtils, "resolveIssue");
    updateSpy = vi.spyOn(apiClient, "updateIssueStatus");
  });

  afterEach(() => {
    resolveIssueSpy.mockRestore();
    updateSpy.mockRestore();
  });

  test("sets status to unresolved", async () => {
    resolveIssueSpy.mockResolvedValue({
      org: "test-org",
      issue: makeMockIssue({ status: "resolved" }),
    });
    updateSpy.mockResolvedValue(makeMockIssue({ status: "unresolved" }));

    const { context } = createMockContext();
    const func = await loadCommand(unresolveCommand);
    await func.call(context, { json: false }, "CLI-G5");

    expect(updateSpy).toHaveBeenCalledWith("123456789", "unresolved", {
      orgSlug: "test-org",
    });
  });
});
