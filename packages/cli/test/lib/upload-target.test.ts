/**
 * Tests for `parseUploadArguments`: when the first argument of an upload
 * command is its `[<org>/<project>]` target rather than a path. Resolving
 * the target is covered through the commands in
 * `test/commands/debug-files/upload.test.ts`.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parseUploadArguments } from "../../src/lib/upload-target.js";

describe("parseUploadArguments", () => {
  let dir: string;
  let savedCwd: string;

  beforeEach(() => {
    savedCwd = process.cwd();
    dir = mkdtempSync(join(tmpdir(), "upload-target-"));
    // Relative paths are checked against the working directory, as the
    // scanners read them
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(savedCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  test("an existing directory named like <org>/<project> is a path", () => {
    mkdirSync(join(dir, "acme", "web"), { recursive: true });
    expect(parseUploadArguments(["acme/web", "./out"])).toEqual({
      paths: ["acme/web", "./out"],
    });
  });

  test("an existing file named like <project> is a path", () => {
    writeFileSync(join(dir, "web"), "");
    expect(parseUploadArguments(["web"])).toEqual({ paths: ["web"] });
  });

  test("a missing <org>/<project> is the target", () => {
    expect(parseUploadArguments(["acme/web", "./out", "./more"])).toEqual({
      paths: ["./out", "./more"],
      target: {
        raw: "acme/web",
        parsed: { type: "explicit", org: "acme", project: "web" },
      },
    });
  });

  test("a missing <project> is the target", () => {
    expect(parseUploadArguments(["web", "./out"])).toEqual({
      paths: ["./out"],
      target: {
        raw: "web",
        parsed: { type: "project-search", projectSlug: "web" },
      },
    });
  });

  test("only the first argument can be the target", () => {
    expect(parseUploadArguments(["./out", "acme/web"])).toEqual({
      paths: ["./out", "acme/web"],
    });
  });

  test.each([
    "./build",
    "build/libfoo.so",
    "app.dSYM",
    "a/b/c",
    "/abs/path",
    "~/symbols",
    "acme/",
    "My Project",
  ])("a missing %j is not slug-shaped, so it stays a path", (arg) => {
    expect(parseUploadArguments([arg, "./out"])).toEqual({
      paths: [arg, "./out"],
    });
  });

  test("no arguments", () => {
    expect(parseUploadArguments([])).toEqual({ paths: [] });
  });
});
