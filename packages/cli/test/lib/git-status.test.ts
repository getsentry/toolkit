/**
 * Paths that `getUncommittedOrUntrackedFilePaths` reads for the wizards'
 * checks before they change files, against a real repository.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { getUncommittedOrUntrackedFilePaths } from "../../src/lib/git.js";

let repo: string;

function git(...args: string[]): void {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "git-status-"));
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "a.js"), "a\n");
  writeFileSync(join(repo, "orig.js"), "o\n");
  git("add", "--all");
  git("commit", "--quiet", "-m", "Initial");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("getUncommittedOrUntrackedFilePaths", () => {
  test("keeps the path of an unstaged change listed first", () => {
    // git lists this as ` M a.js`; a trimmed read would lose the `a`.
    writeFileSync(join(repo, "a.js"), "changed\n");

    expect(getUncommittedOrUntrackedFilePaths(repo)).toEqual(["a.js"]);
  });

  test("returns untracked paths verbatim, shell metacharacters included", () => {
    const names = ["$(touch pwned).js", "a;id;b.js", "with space.txt"];
    for (const name of names) {
      writeFileSync(join(repo, name), "x\n");
    }

    expect(getUncommittedOrUntrackedFilePaths(repo).sort()).toEqual(
      [...names].sort(),
    );
  });

  test("returns only the new path of a staged rename", () => {
    git("mv", "orig.js", "renamed.js");
    writeFileSync(join(repo, "other.js"), "x\n");

    expect(getUncommittedOrUntrackedFilePaths(repo).sort()).toEqual([
      "other.js",
      "renamed.js",
    ]);
  });

  test("returns an empty list for a clean work tree", () => {
    expect(getUncommittedOrUntrackedFilePaths(repo)).toEqual([]);
  });

  test("returns an empty list outside a work tree", () => {
    const dir = mkdtempSync(join(tmpdir(), "git-status-none-"));
    try {
      expect(getUncommittedOrUntrackedFilePaths(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
