/**
 * Release Propose-Version Command Tests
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
import { proposeVersionCommand } from "../../../src/commands/release/propose-version.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as git from "../../../src/lib/git.js";
import { useTestConfigDir, loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

useTestConfigDir("release-propose-version-");

function createMockContext(
  cwd = "/tmp",
  env: Record<string, string> = {},
  isTTY = false,
) {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  const stderrWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite, isTTY },
      stderr: { write: stderrWrite },
      cwd,
      env,
    },
    stdoutWrite,
    stderrWrite,
  };
}

describe("release propose-version", () => {
  let getHeadCommitSpy: MockInstance<(typeof git)["getHeadCommit"]>;

  beforeEach(() => {
    getHeadCommitSpy = vi.spyOn(git, "getHeadCommit");
  });

  afterEach(() => {
    getHeadCommitSpy.mockRestore();
  });

  test("outputs HEAD SHA in JSON mode when no env vars set", async () => {
    getHeadCommitSpy.mockReturnValue(
      "abc123def456789012345678901234567890abcd",
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(proposeVersionCommand);
    await func.call(context, { json: true });

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.version).toBe("abc123def456789012345678901234567890abcd");
  });

  test("outputs bare SHA in human mode", async () => {
    getHeadCommitSpy.mockReturnValue(
      "abc123def456789012345678901234567890abcd",
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(proposeVersionCommand);
    await func.call(context, { json: false });

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("abc123def456789012345678901234567890abcd");
  });

  test("piped stdout holds only the version; the hint goes to stderr", async () => {
    getHeadCommitSpy.mockReturnValue("abc123");

    const { context, stdoutWrite, stderrWrite } = createMockContext();
    const func = await loadCommand(proposeVersionCommand);
    await func.call(context, { json: false });

    // `$(sentry release propose-version)` must capture the version alone
    // (getsentry/toolkit#2531).
    const stdout = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(stdout).toBe("abc123\n");
    const stderr = stderrWrite.mock.calls.map((c) => c[0]).join("");
    expect(stderr).toContain("Detected from git HEAD");
  });

  test("a terminal shows the hint below the version", async () => {
    getHeadCommitSpy.mockReturnValue("abc123");

    const { context, stdoutWrite, stderrWrite } = createMockContext(
      "/tmp",
      {},
      true,
    );
    const func = await loadCommand(proposeVersionCommand);
    await func.call(context, { json: false });

    const stdout = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(stdout).toContain("abc123");
    expect(stdout).toContain("Detected from git HEAD");
    expect(stderrWrite).not.toHaveBeenCalled();
  });

  test("passes cwd to getHeadCommit", async () => {
    getHeadCommitSpy.mockReturnValue("deadbeef");

    const { context } = createMockContext("/my/project");
    const func = await loadCommand(proposeVersionCommand);
    await func.call(context, { json: true });

    expect(getHeadCommitSpy).toHaveBeenCalledWith("/my/project");
  });

  test("propagates git errors", async () => {
    getHeadCommitSpy.mockImplementation(() => {
      throw new Error("Not a git repository");
    });

    const { context } = createMockContext();
    const func = await loadCommand(proposeVersionCommand);

    await expect(func.call(context, { json: false })).rejects.toThrow(
      "Not a git repository",
    );
  });

  test("prefers SENTRY_RELEASE env var over git", async () => {
    const { context, stdoutWrite } = createMockContext("/tmp", {
      SENTRY_RELEASE: "my-release-1.0",
    });
    const func = await loadCommand(proposeVersionCommand);
    await func.call(context, { json: true });

    // Should NOT call getHeadCommit
    expect(getHeadCommitSpy).not.toHaveBeenCalled();
    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.version).toBe("my-release-1.0");
  });

  test("prefers CI env vars in priority order", async () => {
    const { context, stdoutWrite } = createMockContext("/tmp", {
      CIRCLE_SHA1: "circle-sha",
      SOURCE_VERSION: "heroku-version",
    });
    const func = await loadCommand(proposeVersionCommand);
    await func.call(context, { json: true });

    // SOURCE_VERSION has higher priority than CIRCLE_SHA1
    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.version).toBe("heroku-version");
  });

  test("skips empty env vars", async () => {
    getHeadCommitSpy.mockReturnValue("git-sha");

    const { context, stdoutWrite } = createMockContext("/tmp", {
      SENTRY_RELEASE: "",
      SOURCE_VERSION: "  ",
    });
    const func = await loadCommand(proposeVersionCommand);
    await func.call(context, { json: true });

    // Empty/whitespace env vars are skipped, falls through to git
    expect(getHeadCommitSpy).toHaveBeenCalled();
    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    const parsed = JSON.parse(output);
    expect(parsed.version).toBe("git-sha");
  });
});
