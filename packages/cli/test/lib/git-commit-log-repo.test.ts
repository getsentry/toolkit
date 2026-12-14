/**
 * Commit messages and patch sets that `getCommitLog` reads for
 * `release set-commits --local`, against a real repository.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getCommitLog } from "../../src/lib/git.js";

let repo: string;
let commitTime = Date.parse("2026-01-01T00:00:00Z") / 1000;

/** Run git with a later commit date each time, so `git log` order is fixed. */
function git(...args: string[]): string {
  commitTime += 60;
  const date = `${commitTime} +0000`;
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  }).trim();
}

function commit(message: string): void {
  git("add", "--all");
  git("commit", "--quiet", "--allow-empty", "-m", message);
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "git-commit-log-"));
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");

  writeFileSync(join(repo, "app.js"), "a\n");
  commit("Add the app");

  writeFileSync(join(repo, "app.js"), "b\n");
  writeFileSync(join(repo, "answer.test.js"), "t\n");
  commit("Change the answer\n\nFixes EXAMPLE-APP-1");

  git("checkout", "--quiet", "-b", "side");
  writeFileSync(join(repo, "side.js"), "s\n");
  commit("Add the side file");
  git("checkout", "--quiet", "main");
  git("merge", "--quiet", "--no-ff", "side", "-m", "Merge side");

  git("mv", "app.js", "main.js");
  unlinkSync(join(repo, "answer.test.js"));
  commit("Rename the app and drop its test");

  commit("Empty commit");
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("getCommitLog against a real repository", () => {
  test("sends each commit's full message and the files it changed", () => {
    const commits = getCommitLog(repo, {}).map(({ message, patch_set }) => ({
      message,
      patch_set,
    }));

    expect(commits).toEqual([
      { message: "Empty commit", patch_set: undefined },
      {
        message: "Rename the app and drop its test",
        patch_set: [
          { path: "answer.test.js", type: "D" },
          { path: "app.js", type: "D" },
          { path: "main.js", type: "A" },
        ],
      },
      // git log shows no diff for a merge commit.
      { message: "Merge side", patch_set: undefined },
      {
        message: "Add the side file",
        patch_set: [{ path: "side.js", type: "A" }],
      },
      {
        message: "Change the answer\n\nFixes EXAMPLE-APP-1",
        patch_set: [
          { path: "answer.test.js", type: "A" },
          { path: "app.js", type: "M" },
        ],
      },
      { message: "Add the app", patch_set: [{ path: "app.js", type: "A" }] },
    ]);
  });

  test("limits the patch set to the requested paths", () => {
    const commits = getCommitLog(repo, { paths: ["main.js"] });

    expect(commits).toHaveLength(1);
    expect(commits[0]?.patch_set).toEqual([{ path: "main.js", type: "A" }]);
  });
});
