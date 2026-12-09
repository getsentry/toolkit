/**
 * Release Set-Commits Command Tests
 *
 * Tests the --commit flag parsing (single SHA, ranges, validation)
 * and mode mutual exclusivity.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from "vitest";
import { setCommitsCommand } from "../../../src/commands/release/set-commits.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

import { NO_REPO_INTEGRATIONS_MESSAGE } from "../../../src/lib/api/releases.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
import { getDatabase } from "../../../src/lib/db/index.js";
import { setMetadata } from "../../../src/lib/db/utils.js";
import { ApiError, ValidationError } from "../../../src/lib/errors.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as gitLib from "../../../src/lib/git.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
import type { SentryRelease } from "../../../src/types/index.js";
import { useTestConfigDir, loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

useTestConfigDir("release-set-commits-");

const sampleRelease: SentryRelease = {
  id: 1,
  version: "1.0.0",
  shortVersion: "1.0.0",
  status: "open",
  dateCreated: "2025-01-01T00:00:00Z",
  dateReleased: null,
  commitCount: 3,
  deployCount: 0,
  newGroups: 0,
  authors: [],
  projects: [],
  data: {},
  versionInfo: null,
};

function createMockContext(cwd = "/tmp") {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  const stderrWrite = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      stdout: { write: stdoutWrite },
      stderr: { write: stderrWrite },
      cwd,
    },
    stdoutWrite,
    stderrWrite,
  };
}

describe("release set-commits --commit", () => {
  let setCommitsWithRefsSpy: MockInstance<
    (typeof apiClient)["setCommitsWithRefs"]
  >;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;

  beforeEach(() => {
    setCommitsWithRefsSpy = vi.spyOn(apiClient, "setCommitsWithRefs");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
  });

  afterEach(() => {
    setCommitsWithRefsSpy.mockRestore();
    resolveOrgSpy.mockRestore();
  });

  test("parses single REPO@SHA", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsWithRefsSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: "owner/repo@abc123",
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsWithRefsSpy).toHaveBeenCalledWith("my-org", "1.0.0", [
      { repository: "owner/repo", commit: "abc123" },
    ]);
  });

  test("explains a repository the org does not have", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    const serverError = new ApiError(
      "API request failed: 400 Bad Request",
      400,
      JSON.stringify({ refs: ["Invalid repository names: owner/repo"] }),
      "organizations/my-org/releases/1.0.0/",
    );
    setCommitsWithRefsSpy.mockRejectedValue(serverError);
    const correctSpy = vi
      .spyOn(apiClient, "correctRefRepositories")
      .mockResolvedValue(undefined);
    const explainSpy = vi
      .spyOn(apiClient, "explainSetCommitsError")
      .mockResolvedValue(new ValidationError("explained", "commit.repository"));

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await expect(
      func.call(
        context,
        {
          auto: false,
          local: false,
          clear: false,
          commit: "owner/repo@abc123",
          "initial-depth": 20,
          json: true,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("explained");

    expect(explainSpy).toHaveBeenCalledWith(
      "my-org",
      "1.0.0",
      [{ repository: "owner/repo", commit: "abc123" }],
      serverError,
    );
    correctSpy.mockRestore();
    explainSpy.mockRestore();
  });

  test("retries with Sentry's repository name when only the form differs", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    const serverError = new ApiError(
      "API request failed: 400 Bad Request",
      400,
      JSON.stringify({ refs: ["Invalid repository names: Owner/Repo"] }),
      "organizations/my-org/releases/1.0.0/",
    );
    setCommitsWithRefsSpy
      .mockRejectedValueOnce(serverError)
      .mockResolvedValueOnce(sampleRelease);
    const corrected = [{ repository: "owner/repo", commit: "abc123" }];
    const correctSpy = vi
      .spyOn(apiClient, "correctRefRepositories")
      .mockResolvedValue(corrected);

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: "Owner/Repo@abc123",
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(correctSpy).toHaveBeenCalledWith(
      "my-org",
      [{ repository: "Owner/Repo", commit: "abc123" }],
      serverError,
    );
    expect(setCommitsWithRefsSpy).toHaveBeenLastCalledWith(
      "my-org",
      "1.0.0",
      corrected,
    );
    correctSpy.mockRestore();
  });

  test("parses REPO@PREV..SHA range", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsWithRefsSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: "owner/repo@abc123..def456",
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsWithRefsSpy).toHaveBeenCalledWith("my-org", "1.0.0", [
      {
        repository: "owner/repo",
        commit: "def456",
        previousCommit: "abc123",
      },
    ]);
  });

  test("parses comma-separated refs", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsWithRefsSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: "repo-a@sha1,repo-b@prev..sha2",
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsWithRefsSpy).toHaveBeenCalledWith("my-org", "1.0.0", [
      { repository: "repo-a", commit: "sha1" },
      { repository: "repo-b", commit: "sha2", previousCommit: "prev" },
    ]);
  });

  test("throws on invalid format (no @)", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);

    await expect(
      func.call(
        context,
        {
          auto: false,
          local: false,
          clear: false,
          commit: "invalid-no-at-sign",
          "initial-depth": 20,
          json: false,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("Invalid commit format");
  });

  test("throws when --commit used with --auto", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);

    await expect(
      func.call(
        context,
        {
          auto: true,
          local: false,
          clear: false,
          commit: "repo@sha",
          "initial-depth": 20,
          json: false,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("Only one of --auto, --local, or --commit");
  });
});

describe("release set-commits --clear", () => {
  let setCommitsWithRefsSpy: MockInstance<
    (typeof apiClient)["setCommitsWithRefs"]
  >;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;

  beforeEach(() => {
    setCommitsWithRefsSpy = vi.spyOn(apiClient, "setCommitsWithRefs");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
  });

  afterEach(() => {
    setCommitsWithRefsSpy.mockRestore();
    resolveOrgSpy.mockRestore();
  });

  test("renders a release response without a version", async () => {
    // Sentry always returns `version`, but Sentry-compatible servers and
    // local mocks can omit it.
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    const { version: _, ...releaseWithoutVersion } = sampleRelease;
    setCommitsWithRefsSpy.mockResolvedValue(
      releaseWithoutVersion as SentryRelease,
    );

    const { context, stdoutWrite } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: true,
        commit: undefined,
        "initial-depth": 20,
        json: false,
      },
      "1.0.0",
    );

    const output = stdoutWrite.mock.calls.map((c) => c[0]).join("");
    expect(output).toContain("Commits Set");
  });

  // The server only clears commits when it receives an explicitly-empty
  // `refs` array; an empty `commits` list silently no-ops. This guards
  // against regressing back to the `updateRelease({ commits: [] })` path.
  test("sends an empty refs array to clear commits", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsWithRefsSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: true,
        commit: undefined,
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsWithRefsSpy).toHaveBeenCalledWith("my-org", "1.0.0", []);
  });
});

describe("release set-commits --auto", () => {
  let setCommitsAutoSpy: MockInstance<(typeof apiClient)["setCommitsAuto"]>;
  let setCommitsLocalSpy: MockInstance<(typeof apiClient)["setCommitsLocal"]>;
  let getPreviousReleaseCommitSpy: MockInstance<
    (typeof apiClient)["getPreviousReleaseCommit"]
  >;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;

  const autoFlags = {
    auto: true,
    local: false,
    clear: false,
    commit: undefined,
    "initial-depth": 20,
    json: true,
  };
  // A git checkout to fall back to.
  const repoRoot = new URL("../../..", import.meta.url).pathname.replace(
    /\/$/,
    "",
  );

  beforeEach(() => {
    setCommitsAutoSpy = vi.spyOn(apiClient, "setCommitsAuto");
    setCommitsLocalSpy = vi
      .spyOn(apiClient, "setCommitsLocal")
      .mockResolvedValue(sampleRelease);
    getPreviousReleaseCommitSpy = vi
      .spyOn(apiClient, "getPreviousReleaseCommit")
      .mockResolvedValue(undefined);
    resolveOrgSpy = vi
      .spyOn(resolveTarget, "resolveOrg")
      .mockResolvedValue({ org: "my-org" });
  });

  afterEach(() => {
    setCommitsAutoSpy.mockRestore();
    setCommitsLocalSpy.mockRestore();
    getPreviousReleaseCommitSpy.mockRestore();
    resolveOrgSpy.mockRestore();
  });

  test("passes cwd to setCommitsAuto", async () => {
    setCommitsAutoSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext("/my/project");
    const func = await loadCommand(setCommitsCommand);
    await func.call(context, autoFlags, "1.0.0");

    expect(setCommitsAutoSpy).toHaveBeenCalledWith(
      "my-org",
      "1.0.0",
      "/my/project",
    );
  });

  test("falls back to local git with a warning when the org has no repository integration", async () => {
    setCommitsAutoSpy.mockRejectedValue(
      new ApiError(
        NO_REPO_INTEGRATIONS_MESSAGE,
        404,
        undefined,
        "organizations/my-org/repos/",
      ),
    );
    let stderr = "";
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderr += String(chunk);
        return true;
      });

    try {
      const { context } = createMockContext(repoRoot);
      const func = await loadCommand(setCommitsCommand);
      await func.call(context, autoFlags, "1.0.0");
      // The next run asks Sentry again instead of trusting the cached miss.
      await func.call(context, autoFlags, "1.0.0");
    } finally {
      stderrSpy.mockRestore();
    }

    expect(setCommitsAutoSpy).toHaveBeenCalledTimes(2);
    expect(setCommitsLocalSpy).toHaveBeenCalledTimes(2);
    expect(stderr).toContain(
      "Could not auto-discover commits (no repository integration). Falling back to local git history.",
    );
  });

  test.each([
    { status: 400, message: "Invalid commit SHA." },
    { status: 404, message: "The requested resource does not exist" },
  ])(
    "propagates unrelated $status errors without falling back",
    async ({ status, message }) => {
      setCommitsAutoSpy.mockRejectedValue(
        new ApiError(message, status, undefined, "releases/1.0.0/"),
      );

      const { context } = createMockContext(repoRoot);
      const func = await loadCommand(setCommitsCommand);
      await expect(func.call(context, autoFlags, "1.0.0")).rejects.toThrow(
        message,
      );
      expect(setCommitsLocalSpy).not.toHaveBeenCalled();
    },
  );
});

describe("release set-commits (default mode)", () => {
  let setCommitsAutoSpy: MockInstance<(typeof apiClient)["setCommitsAuto"]>;
  let setCommitsLocalSpy: MockInstance<(typeof apiClient)["setCommitsLocal"]>;
  let getPreviousReleaseCommitSpy: MockInstance<
    (typeof apiClient)["getPreviousReleaseCommit"]
  >;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;

  beforeEach(() => {
    setCommitsAutoSpy = vi.spyOn(apiClient, "setCommitsAuto");
    setCommitsLocalSpy = vi.spyOn(apiClient, "setCommitsLocal");
    getPreviousReleaseCommitSpy = vi
      .spyOn(apiClient, "getPreviousReleaseCommit")
      .mockResolvedValue(undefined);
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
  });

  afterEach(() => {
    setCommitsAutoSpy.mockRestore();
    setCommitsLocalSpy.mockRestore();
    getPreviousReleaseCommitSpy.mockRestore();
    resolveOrgSpy.mockRestore();
  });

  test.each([
    { status: 400, message: "Invalid commit SHA." },
    { status: 404, message: "The requested resource does not exist" },
  ])(
    "propagates unrelated $status errors from setCommitsAuto",
    async ({ status, message }) => {
      resolveOrgSpy.mockResolvedValue({ org: "my-org" });
      setCommitsAutoSpy.mockRejectedValue(
        new ApiError(message, status, undefined, "releases/1.0.0/"),
      );

      const repoRoot = new URL("../../..", import.meta.url).pathname.replace(
        /\/$/,
        "",
      );
      const { context } = createMockContext(repoRoot);
      const func = await loadCommand(setCommitsCommand);
      await expect(
        func.call(
          context,
          {
            auto: false,
            local: false,
            clear: false,
            commit: undefined,
            "initial-depth": 20,
            json: true,
          },
          "1.0.0",
        ),
      ).rejects.toThrow(message);

      expect(setCommitsAutoSpy).toHaveBeenCalled();
      expect(setCommitsLocalSpy).not.toHaveBeenCalled();
    },
  );

  test("falls back to local only on the no-repo-integration 404", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsAutoSpy.mockRejectedValue(
      new ApiError(
        NO_REPO_INTEGRATIONS_MESSAGE,
        404,
        undefined,
        "releases/1.0.0/",
      ),
    );
    setCommitsLocalSpy.mockResolvedValue(sampleRelease);

    const repoRoot = new URL("../../..", import.meta.url).pathname.replace(
      /\/$/,
      "",
    );
    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsAutoSpy).toHaveBeenCalled();
    expect(setCommitsLocalSpy).toHaveBeenCalled();
  });

  test("falls back to local on ValidationError from auto", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsAutoSpy.mockRejectedValue(
      new ValidationError(
        "No Sentry repository matching 'foo/bar'.",
        "repository",
      ),
    );
    setCommitsLocalSpy.mockResolvedValue(sampleRelease);

    // Use the actual repo root as cwd so getCommitLog can read git history
    const repoRoot = new URL("../../..", import.meta.url).pathname.replace(
      /\/$/,
      "",
    );
    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsAutoSpy).toHaveBeenCalled();
    expect(setCommitsLocalSpy).toHaveBeenCalled();
  });
});

// https://github.com/getsentry/toolkit/issues/2472
describe("release set-commits (default mode, previous release)", () => {
  let setCommitsAutoSpy: MockInstance<(typeof apiClient)["setCommitsAuto"]>;
  let setCommitsLocalSpy: MockInstance<(typeof apiClient)["setCommitsLocal"]>;
  let getPreviousReleaseCommitSpy: MockInstance<
    (typeof apiClient)["getPreviousReleaseCommit"]
  >;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;
  let cwd: string;

  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Jane", "-c", "user.email=jane@example.com", ...args],
      { cwd, encoding: "utf-8" },
    ).trim();

  /** Create an empty commit and return its SHA. */
  const commit = (message: string) => {
    git("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", message);
    return git("rev-parse", "HEAD");
  };

  /** Run the default mode and return the messages of the commits it sent. */
  const sentMessages = async (initialDepth = 20) => {
    const { context } = createMockContext(cwd);
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        "initial-depth": initialDepth,
        json: true,
      },
      "1.0.0",
    );
    return setCommitsLocalSpy.mock.lastCall?.[2].map((c) => c.message);
  };

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "set-commits-previous-"));
    git("init", "-q", "-b", "main");
    resolveOrgSpy = vi
      .spyOn(resolveTarget, "resolveOrg")
      .mockResolvedValue({ org: "my-org" });
    setCommitsAutoSpy = vi
      .spyOn(apiClient, "setCommitsAuto")
      .mockRejectedValue(
        new ApiError(
          NO_REPO_INTEGRATIONS_MESSAGE,
          404,
          undefined,
          "releases/1.0.0/",
        ),
      );
    setCommitsLocalSpy = vi
      .spyOn(apiClient, "setCommitsLocal")
      .mockResolvedValue(sampleRelease);
    getPreviousReleaseCommitSpy = vi
      .spyOn(apiClient, "getPreviousReleaseCommit")
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    setCommitsAutoSpy.mockRestore();
    setCommitsLocalSpy.mockRestore();
    getPreviousReleaseCommitSpy.mockRestore();
    resolveOrgSpy.mockRestore();
    rmSync(cwd, { recursive: true, force: true });
  });

  test("sends only the commits after the previous release's commit", async () => {
    commit("one");
    const released = commit("two");
    commit("three");
    commit("four");
    getPreviousReleaseCommitSpy.mockResolvedValue(released);

    // The range bounds itself: --initial-depth doesn't cut it short.
    expect(await sentMessages(1)).toEqual(["four", "three"]);
    expect(getPreviousReleaseCommitSpy).toHaveBeenCalledWith("my-org", "1.0.0");

    // The second run skips --auto through the cached missing integration.
    expect(await sentMessages(1)).toEqual(["four", "three"]);
    expect(setCommitsAutoSpy).toHaveBeenCalledTimes(1);
  });

  test("leaves the release alone when HEAD is the previous release's commit", async () => {
    commit("one");
    getPreviousReleaseCommitSpy.mockResolvedValue(commit("two"));
    const getReleaseSpy = vi
      .spyOn(apiClient, "getRelease")
      .mockResolvedValue(sampleRelease);

    try {
      expect(await sentMessages()).toBeUndefined();
      expect(setCommitsLocalSpy).not.toHaveBeenCalled();
      expect(getReleaseSpy).toHaveBeenCalledWith("my-org", "1.0.0");
    } finally {
      getReleaseSpy.mockRestore();
    }
  });

  test("also uses it when no Sentry repository matches", async () => {
    const released = commit("one");
    commit("two");
    getPreviousReleaseCommitSpy.mockResolvedValue(released);
    setCommitsAutoSpy.mockRejectedValue(
      new ValidationError("No Sentry repository matching.", "repository"),
    );

    expect(await sentMessages()).toEqual(["two"]);
  });

  test.each([
    ["there is no previous release", () => {}],
    [
      "its commit is not in the local history",
      () => getPreviousReleaseCommitSpy.mockResolvedValue("f".repeat(40)),
    ],
    [
      "its commit is only on another branch",
      () => {
        git("checkout", "-q", "-b", "other");
        getPreviousReleaseCommitSpy.mockResolvedValue(commit("other"));
        git("checkout", "-q", "main");
      },
    ],
    [
      "its commit looks like a git option",
      () => getPreviousReleaseCommitSpy.mockResolvedValue("--all"),
    ],
  ])("reads --initial-depth commits when %s", async (_case, setUp) => {
    commit("one");
    commit("two");
    commit("three");
    setUp();

    expect(await sentMessages(2)).toEqual(["three", "two"]);
  });
});

describe("release set-commits without a git checkout", () => {
  let setCommitsAutoSpy: MockInstance<(typeof apiClient)["setCommitsAuto"]>;
  let setCommitsLocalSpy: MockInstance<(typeof apiClient)["setCommitsLocal"]>;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;
  let noGitDir: string;

  beforeEach(() => {
    setCommitsAutoSpy = vi.spyOn(apiClient, "setCommitsAuto");
    setCommitsLocalSpy = vi.spyOn(apiClient, "setCommitsLocal");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    // Docker and Vercel builds run without .git.
    noGitDir = mkdtempSync(join(tmpdir(), "set-commits-no-git-"));
  });

  afterEach(() => {
    setCommitsAutoSpy.mockRestore();
    setCommitsLocalSpy.mockRestore();
    resolveOrgSpy.mockRestore();
    rmSync(noGitDir, { recursive: true, force: true });
  });

  const defaultFlags = {
    auto: false,
    local: false,
    clear: false,
    commit: undefined,
    "initial-depth": 20,
    json: true,
  };

  test("default mode reports the auto-discovery error instead of reading git", async () => {
    const autoError = new ValidationError(
      "Could not determine the repository.",
      "repository",
    );
    setCommitsAutoSpy.mockRejectedValue(autoError);

    const { context } = createMockContext(noGitDir);
    const func = await loadCommand(setCommitsCommand);
    await expect(func.call(context, defaultFlags, "1.0.0")).rejects.toBe(
      autoError,
    );
    expect(setCommitsLocalSpy).not.toHaveBeenCalled();
  });

  test("--auto reports the no-integration error instead of reading git", async () => {
    const autoError = new ApiError(
      NO_REPO_INTEGRATIONS_MESSAGE,
      404,
      undefined,
      "organizations/my-org/repos/",
    );
    setCommitsAutoSpy.mockRejectedValue(autoError);

    const { context } = createMockContext(noGitDir);
    const func = await loadCommand(setCommitsCommand);
    await expect(
      func.call(context, { ...defaultFlags, auto: true }, "1.0.0"),
    ).rejects.toBe(autoError);
    expect(setCommitsLocalSpy).not.toHaveBeenCalled();
  });

  test("--local explains that it needs a git checkout", async () => {
    const { context } = createMockContext(noGitDir);
    const func = await loadCommand(setCommitsCommand);
    const error = await Promise.resolve(
      func.call(context, { ...defaultFlags, local: true }, "1.0.0"),
    ).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: "ValidationError", field: "local" });
    expect((error as Error).message).toContain(
      "sentry release set-commits my-org/1.0.0 --commit owner/repo@<commit-sha>",
    );
    expect(setCommitsLocalSpy).not.toHaveBeenCalled();
  });
});

describe("release set-commits --path", () => {
  let setCommitsAutoSpy: MockInstance<(typeof apiClient)["setCommitsAuto"]>;
  let setCommitsLocalSpy: MockInstance<(typeof apiClient)["setCommitsLocal"]>;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;

  // Use the actual repo root as cwd so getCommitLog can read git history
  const repoRoot = new URL("../../..", import.meta.url).pathname.replace(
    /\/$/,
    "",
  );

  beforeEach(() => {
    setCommitsAutoSpy = vi.spyOn(apiClient, "setCommitsAuto");
    setCommitsLocalSpy = vi.spyOn(apiClient, "setCommitsLocal");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
  });

  afterEach(() => {
    setCommitsAutoSpy.mockRestore();
    setCommitsLocalSpy.mockRestore();
    resolveOrgSpy.mockRestore();
  });

  test("implies local mode (no --auto needed)", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsLocalSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        path: "src",
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsLocalSpy).toHaveBeenCalled();
    expect(setCommitsAutoSpy).not.toHaveBeenCalled();
  });

  test("accepts comma-separated paths in local mode", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsLocalSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        path: "src,test",
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsLocalSpy).toHaveBeenCalled();
    expect(setCommitsAutoSpy).not.toHaveBeenCalled();
  });

  test("throws when --path has only empty/whitespace tokens", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);

    await expect(
      func.call(
        context,
        {
          auto: false,
          local: false,
          clear: false,
          commit: undefined,
          path: " , ",
          "initial-depth": 20,
          json: false,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("--path requires at least one non-empty path");
  });

  test("throws when --path used with --auto", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);

    await expect(
      func.call(
        context,
        {
          auto: true,
          local: false,
          clear: false,
          commit: undefined,
          path: "apps/mobile",
          "initial-depth": 20,
          json: false,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("--path cannot be combined with --auto or --commit");
  });

  test("throws when --path used with --commit", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);

    await expect(
      func.call(
        context,
        {
          auto: false,
          local: false,
          clear: false,
          commit: "repo@a..b",
          path: "apps/mobile",
          "initial-depth": 20,
          json: false,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("--path cannot be combined with --auto or --commit");
  });
});

describe("release set-commits --from", () => {
  let setCommitsAutoSpy: MockInstance<(typeof apiClient)["setCommitsAuto"]>;
  let setCommitsLocalSpy: MockInstance<(typeof apiClient)["setCommitsLocal"]>;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;
  let getCommitLogSpy: MockInstance<(typeof gitLib)["getCommitLog"]>;

  // Use the actual repo root as cwd so the git remote/shallow helpers resolve.
  const repoRoot = new URL("../../..", import.meta.url).pathname.replace(
    /\/$/,
    "",
  );

  beforeEach(() => {
    setCommitsAutoSpy = vi.spyOn(apiClient, "setCommitsAuto");
    setCommitsLocalSpy = vi.spyOn(apiClient, "setCommitsLocal");
    resolveOrgSpy = vi.spyOn(resolveTarget, "resolveOrg");
    // Stub the git log so the range doesn't depend on real repo history —
    // CI checks out a shallow clone where HEAD~N does not exist.
    getCommitLogSpy = vi.spyOn(gitLib, "getCommitLog").mockReturnValue([
      {
        id: "abc123",
        message: "commit",
        author_name: "Jane",
        author_email: "jane@example.com",
        timestamp: "2026-01-01T00:00:00Z",
      },
    ]);
  });

  afterEach(() => {
    setCommitsAutoSpy.mockRestore();
    setCommitsLocalSpy.mockRestore();
    resolveOrgSpy.mockRestore();
    getCommitLogSpy.mockRestore();
  });

  test("implies local mode and reads the <ref>..HEAD range", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsLocalSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        from: "HEAD~1",
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsLocalSpy).toHaveBeenCalled();
    expect(setCommitsAutoSpy).not.toHaveBeenCalled();
    // A range is self-bounding, so depth 0 (no cap) is passed.
    expect(getCommitLogSpy).toHaveBeenCalledWith(
      repoRoot,
      expect.objectContaining({ from: "HEAD~1", depth: 0, paths: [] }),
    );
  });

  test("combines with --path in local mode", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });
    setCommitsLocalSpy.mockResolvedValue(sampleRelease);

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        from: "HEAD~3",
        path: "src,test",
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsLocalSpy).toHaveBeenCalled();
    expect(setCommitsAutoSpy).not.toHaveBeenCalled();
    expect(getCommitLogSpy).toHaveBeenCalledWith(
      repoRoot,
      expect.objectContaining({ from: "HEAD~3", paths: ["src", "test"] }),
    );
  });

  test("throws when --from looks like an option", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);

    await expect(
      func.call(
        context,
        {
          auto: false,
          local: false,
          clear: false,
          commit: undefined,
          from: "--format=%H",
          "initial-depth": 20,
          json: false,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("--from must be a git ref, not a CLI flag");
  });

  test("throws when --from is empty/whitespace", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);

    await expect(
      func.call(
        context,
        {
          auto: false,
          local: false,
          clear: false,
          commit: undefined,
          from: "  ",
          "initial-depth": 20,
          json: false,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("--from requires a non-empty git ref");
  });

  test("throws when --from used with --auto", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);

    await expect(
      func.call(
        context,
        {
          auto: true,
          local: false,
          clear: false,
          commit: undefined,
          from: "v0.9.0",
          "initial-depth": 20,
          json: false,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("--from cannot be combined with --auto or --commit");
  });

  test("throws when --from used with --commit", async () => {
    resolveOrgSpy.mockResolvedValue({ org: "my-org" });

    const { context } = createMockContext(repoRoot);
    const func = await loadCommand(setCommitsCommand);

    await expect(
      func.call(
        context,
        {
          auto: false,
          local: false,
          clear: false,
          commit: "repo@a..b",
          from: "v0.9.0",
          "initial-depth": 20,
          json: false,
        },
        "1.0.0",
      ),
    ).rejects.toThrow("--from cannot be combined with --auto or --commit");
  });
});

describe("release set-commits repo integration cache", () => {
  let setCommitsAutoSpy: MockInstance<(typeof apiClient)["setCommitsAuto"]>;
  let setCommitsLocalSpy: MockInstance<(typeof apiClient)["setCommitsLocal"]>;
  let getPreviousReleaseCommitSpy: MockInstance<
    (typeof apiClient)["getPreviousReleaseCommit"]
  >;
  let resolveOrgSpy: MockInstance<(typeof resolveTarget)["resolveOrg"]>;
  let isInsideGitWorkTreeSpy: MockInstance<
    (typeof gitLib)["isInsideGitWorkTree"]
  >;
  let getRepositoryNameSpy: MockInstance<(typeof gitLib)["getRepositoryName"]>;
  let getCommitLogSpy: MockInstance<(typeof gitLib)["getCommitLog"]>;

  beforeEach(() => {
    setCommitsAutoSpy = vi
      .spyOn(apiClient, "setCommitsAuto")
      .mockResolvedValue(sampleRelease);
    setCommitsLocalSpy = vi
      .spyOn(apiClient, "setCommitsLocal")
      .mockResolvedValue(sampleRelease);
    getPreviousReleaseCommitSpy = vi
      .spyOn(apiClient, "getPreviousReleaseCommit")
      .mockResolvedValue(undefined);
    resolveOrgSpy = vi
      .spyOn(resolveTarget, "resolveOrg")
      .mockResolvedValue({ org: "cache-org" });
    isInsideGitWorkTreeSpy = vi
      .spyOn(gitLib, "isInsideGitWorkTree")
      .mockReturnValue(true);
    getRepositoryNameSpy = vi
      .spyOn(gitLib, "getRepositoryName")
      .mockReturnValue("owner/repo");
    getCommitLogSpy = vi.spyOn(gitLib, "getCommitLog").mockReturnValue([
      {
        id: "abc123",
        message: "feat: test",
        author_name: "Dev",
        author_email: "dev@example.com",
        timestamp: "2025-01-01T00:00:00Z",
      },
    ]);
  });

  afterEach(() => {
    setCommitsAutoSpy.mockRestore();
    setCommitsLocalSpy.mockRestore();
    getPreviousReleaseCommitSpy.mockRestore();
    resolveOrgSpy.mockRestore();
    isInsideGitWorkTreeSpy.mockRestore();
    getRepositoryNameSpy.mockRestore();
    getCommitLogSpy.mockRestore();
  });

  test("ignores a future-dated negative cache entry caused by clock skew", async () => {
    const db = getDatabase();
    setMetadata(db, {
      "repos_configured.cache-org": "false",
      "repos_configured.cache-org.checked_at": String(Date.now() + 60_000),
    });

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsAutoSpy).toHaveBeenCalledWith(
      "cache-org",
      "1.0.0",
      "/tmp",
    );
    expect(setCommitsLocalSpy).not.toHaveBeenCalled();
  });

  test("skips setCommitsAuto when a fresh negative cache entry is within TTL", async () => {
    const db = getDatabase();
    setMetadata(db, {
      "repos_configured.cache-org": "false",
      "repos_configured.cache-org.checked_at": String(Date.now() - 1_000),
    });

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsAutoSpy).not.toHaveBeenCalled();
    expect(setCommitsLocalSpy).toHaveBeenCalledOnce();
  });

  test("ignores a non-numeric checked_at timestamp in the negative cache", async () => {
    const db = getDatabase();
    setMetadata(db, {
      "repos_configured.cache-org": "false",
      "repos_configured.cache-org.checked_at": "not-a-timestamp",
    });

    const { context } = createMockContext();
    const func = await loadCommand(setCommitsCommand);
    await func.call(
      context,
      {
        auto: false,
        local: false,
        clear: false,
        commit: undefined,
        "initial-depth": 20,
        json: true,
      },
      "1.0.0",
    );

    expect(setCommitsAutoSpy).toHaveBeenCalledWith(
      "cache-org",
      "1.0.0",
      "/tmp",
    );
  });
});
