/**
 * Tests for `parseUploadArguments` and `requireOnePath`: when the first
 * argument of an upload command is its `[<org>/<project>]` target rather
 * than a path. Resolving the target is covered in depth through
 * `test/commands/debug-files/upload.test.ts`; the last block checks the
 * other upload commands look it up.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnexpectedPositionalError } from "@stricli/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { uploadCommand as buildUploadCommand } from "../../src/commands/build/upload.js";
import { uploadCommand as codeMappingsUploadCommand } from "../../src/commands/code-mappings/upload.js";
import { uploadCommand as snapshotsUploadCommand } from "../../src/commands/snapshots/upload.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../src/lib/api-client.js";
import { ApiError, ContextError } from "../../src/lib/errors.js";
import {
  parseUploadArguments,
  requireOnePath,
} from "../../src/lib/upload-target.js";
import { loadCommand, useTestConfigDir } from "../helpers.js";

useTestConfigDir("upload-target-");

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

describe("parseUploadArguments for one path", () => {
  test("a lone missing <project> is the path", () => {
    // A build output that doesn't exist yet (`--allow-empty`)
    expect(parseUploadArguments(["dist"], true)).toEqual({ paths: ["dist"] });
  });

  test("the first of two arguments is the target", () => {
    expect(parseUploadArguments(["acme/web", "dist"], true)).toEqual({
      paths: ["dist"],
      target: {
        raw: "acme/web",
        parsed: { type: "explicit", org: "acme", project: "web" },
      },
    });
  });

  test("an empty first of two arguments is no target, as the SDK passes it", () => {
    // `sdk.sourcemap.upload({ directory: "dist" })` runs `["", "dist"]`
    expect(parseUploadArguments(["", "dist"], true)).toEqual({
      paths: ["dist"],
    });
  });

  test("past two arguments, none is the target", () => {
    expect(parseUploadArguments(["acme/web", "a", "b"], true)).toEqual({
      paths: ["acme/web", "a", "b"],
    });
  });
});

describe("requireOnePath", () => {
  const usage = "sentry sourcemap upload [<org>/<project>] <directory>";

  test("returns the one path", () => {
    expect(requireOnePath({ paths: ["dist"] }, "Directory", usage)).toBe(
      "dist",
    );
  });

  test("no path is a ContextError that says how the target was read", () => {
    const input = parseUploadArguments(["acme/web"]);
    expect(() => requireOnePath(input, "Directory", usage)).toThrow(
      ContextError,
    );
    expect(() => requireOnePath(input, "Directory", usage)).toThrow(
      /"acme\/web" is not a file or directory, so it was read as <org>\/<project>/,
    );
  });

  test.each([
    [["./a", "./b"], 1, "./b"],
    [["acme/web", "./a", "./b"], 2, "./b"],
  ])(
    "%j fails as an extra positional, like a one-path tuple",
    (paths, expectedCount, input) => {
      const call = () => requireOnePath({ paths }, "Directory", usage);
      expect(call).toThrow(UnexpectedPositionalError);
      expect(call).toThrow(
        expect.objectContaining({ expectedCount, input }) as Error,
      );
    },
  );
});

describe("upload commands read a first <org>/<project> as the target", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "upload-target-cmd-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  test.each([
    {
      name: "build upload",
      command: buildUploadCommand,
      path: () => {
        writeFileSync(join(dir, "app.apk"), "");
        return join(dir, "app.apk");
      },
    },
    {
      name: "snapshots upload",
      command: snapshotsUploadCommand,
      path: () => dir,
    },
    {
      name: "code-mappings upload",
      command: codeMappingsUploadCommand,
      path: () => {
        const file = join(dir, "map.json");
        writeFileSync(
          file,
          JSON.stringify([{ stackRoot: "a", sourceRoot: "b" }]),
        );
        return file;
      },
    },
  ])("$name looks it up", async ({ command, path }) => {
    const getProject = vi
      .spyOn(apiClient, "getProject")
      .mockRejectedValue(new ApiError("Failed to get project", 404));
    vi.spyOn(apiClient, "listProjects").mockResolvedValue([]);
    const func = await loadCommand(command);
    const writer = { write: () => true };
    await expect(
      func.call(
        { stdout: writer, stderr: writer, cwd: dir },
        {},
        "acme/web",
        path(),
      ),
    ).rejects.toThrow(
      `"acme/web" is not a file or directory, and doesn't match a Sentry project`,
    );
    expect(getProject).toHaveBeenCalledWith("acme", "web");
  });
});
