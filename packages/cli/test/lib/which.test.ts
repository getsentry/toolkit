import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { whichSync } from "../../src/lib/which.js";

describe("whichSync", () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), "which-test-"));
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  test("returns null for an empty command", () => {
    expect(whichSync("")).toBeNull();
  });

  test.skipIf(process.platform === "win32")(
    "finds an executable file in custom PATH and skips directories and non-executables",
    () => {
      const firstDir = join(rootDir, "first");
      const secondDir = join(rootDir, "second");
      mkdirSync(join(firstDir, "tool"), { recursive: true });
      mkdirSync(secondDir, { recursive: true });

      const nonExec = join(firstDir, "plain");
      writeFileSync(nonExec, "#!/bin/sh\n", { mode: 0o644 });

      const execFile = join(secondDir, "tool");
      writeFileSync(execFile, "#!/bin/sh\n", { mode: 0o755 });
      chmodSync(execFile, 0o755);

      const customPath = `${firstDir}${delimiter}${secondDir}`;
      expect(whichSync("tool", { PATH: customPath })).toBe(execFile);
      expect(whichSync("plain", { PATH: customPath })).toBeNull();
    },
  );

  test.skipIf(process.platform === "win32")(
    "does not return shell builtins or keywords and resolves executables with builtin names",
    () => {
      expect(whichSync("cd", { PATH: "" })).toBeNull();
      expect(whichSync("echo", { PATH: "" })).toBeNull();
      expect(whichSync("if", { PATH: "" })).toBeNull();

      const customEcho = join(rootDir, "echo");
      writeFileSync(customEcho, "#!/bin/sh\n", { mode: 0o755 });
      chmodSync(customEcho, 0o755);
      expect(whichSync("echo", { PATH: rootDir })).toBe(customEcho);
    },
  );

  test.skipIf(process.platform === "win32")(
    "resolves dash-prefixed names, symlinks, and explicit paths",
    () => {
      const dashTool = join(rootDir, "-p");
      writeFileSync(dashTool, "#!/bin/sh\n", { mode: 0o755 });
      chmodSync(dashTool, 0o755);

      const link = join(rootDir, "tool-link");
      symlinkSync(dashTool, link);

      expect(whichSync("-p", { PATH: rootDir })).toBe(dashTool);
      expect(whichSync("tool-link", { PATH: rootDir })).toBe(link);
      expect(whichSync(dashTool, { PATH: "" })).toBe(dashTool);
      expect(whichSync(join(rootDir, "missing"), { PATH: rootDir })).toBeNull();
    },
  );
});
