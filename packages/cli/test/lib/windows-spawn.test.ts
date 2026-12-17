/**
 * Tests for resolveSpawnTarget: how `sentry local run` and `sentry monitor
 * run` spawn the user's command on Windows (CLI-3T4). Windows is simulated
 * with the `platform` argument; the PATH lookup uses real files in a temp dir.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { augmentPathForNode } from "../../src/commands/local/run.js";
import {
  COMMAND_LINE_BREAK_FIELD,
  ValidationError,
} from "../../src/lib/errors.js";
import {
  resolveSpawnTarget,
  windowsEnvKey,
} from "../../src/lib/windows-spawn.js";
import { TEST_TMP_DIR } from "../constants.js";

// A PATH entry Node cannot stat (EACCES, EPERM, ENAMETOOLONG) throws even with
// throwIfNoEntry: false. Simulate that for any path under a `locked` dir.
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const statSync = ((path: string, options?: object) => {
    if (String(path).includes(`${sep}locked${sep}`)) {
      throw Object.assign(
        new Error(`EACCES: permission denied, stat '${path}'`),
        { code: "EACCES" },
      );
    }
    return fs.statSync(path, options);
  }) as typeof fs.statSync;
  return { ...fs, statSync };
});

let tmpDir: string;
let nodeDir: string;
let binDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(TEST_TMP_DIR, "windows-spawn-test-"));
  nodeDir = join(tmpDir, "nodejs");
  binDir = join(tmpDir, "node_modules", ".bin");
  await mkdir(nodeDir, { recursive: true });
  await mkdir(binDir, { recursive: true });
  // npm installs an extensionless sh script next to npm.cmd; Windows must
  // not pick it.
  await writeFile(join(nodeDir, "npm"), "");
  await writeFile(join(nodeDir, "npm.cmd"), "");
  await writeFile(join(nodeDir, "node.exe"), "");
  await writeFile(join(binDir, "next.cmd"), "");
  await writeFile(join(nodeDir, "tool.js"), "");
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

/** Resolve as Windows would, with a Windows-style env (`Path`, not `PATH`). */
function onWindows(command: string, args: string[], path = nodeDir) {
  return resolveSpawnTarget(
    command,
    args,
    {
      cwd: tmpDir,
      env: { Path: path, PATHEXT: ".COM;.EXE;.BAT;.CMD", ComSpec: "cmd.exe" },
    },
    "win32",
  );
}

describe("resolveSpawnTarget", () => {
  test("leaves the command alone on other platforms", () => {
    expect(
      resolveSpawnTarget("npm", ["run", "dev"], { cwd: tmpDir, env: {} }),
    ).toEqual({ command: "npm", args: ["run", "dev"] });
  });

  test.each(["npm", "npm.cmd"])(
    "runs %s through cmd.exe instead of failing with EINVAL or ENOENT",
    (command) => {
      expect(onWindows(command, ["run", "dev"])).toEqual({
        command: "cmd.exe",
        args: [
          "/d",
          "/e:ON",
          "/v:OFF",
          "/s",
          "/c",
          `""${join(nodeDir, "npm.cmd")}" "run" "dev""`,
        ],
        windowsVerbatimArguments: true,
      });
    },
  );

  test("runs an .exe directly by its full path", () => {
    expect(onWindows("node", ["server.js"])).toEqual({
      command: join(nodeDir, "node.exe"),
      args: ["server.js"],
    });
  });

  test("runs other PATHEXT matches through cmd.exe, like cross-spawn", () => {
    const target = resolveSpawnTarget(
      "tool",
      [],
      { cwd: tmpDir, env: { Path: nodeDir, PATHEXT: ".EXE;.JS" } },
      "win32",
    );
    expect(target.command).toBe("cmd.exe");
    expect(target.args.at(-1)).toBe(`""${join(nodeDir, "tool.js")}""`);
  });

  test("strips quotes around PATH entries", () => {
    const target = onWindows("npm", [], `"${nodeDir}"`);
    expect(target.args.at(-1)).toBe(`""${join(nodeDir, "npm.cmd")}""`);
  });

  test("finds node_modules/.bin shims on the PATH local run builds", () => {
    // A Windows env copy spells the key `Path`; augmentPathForNode must
    // prepend to it, not add a second `PATH` holding only node_modules/.bin.
    const env = augmentPathForNode(
      { Path: nodeDir, PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      tmpDir,
      "win32",
    );
    expect(env).toEqual({
      Path: `${binDir};${nodeDir}`,
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
    });
    const target = resolveSpawnTarget(
      "next",
      ["dev"],
      { cwd: tmpDir, env },
      "win32",
    );
    expect(target.args.at(-1)).toContain(join(binDir, "next.cmd"));
    expect(
      resolveSpawnTarget("node", [], { cwd: tmpDir, env }, "win32").command,
    ).toBe(join(nodeDir, "node.exe"));
  });

  test("skips a PATH entry it cannot read and keeps searching", () => {
    const locked = join(tmpDir, "locked");
    expect(onWindows("npm", [], `${locked};${nodeDir}`).args.at(-1)).toBe(
      `""${join(nodeDir, "npm.cmd")}""`,
    );
  });

  test("returns an unknown command unchanged so spawn reports ENOENT", () => {
    expect(onWindows("nosuchbinary123", ["x"])).toEqual({
      command: "nosuchbinary123",
      args: ["x"],
    });
  });

  test("quotes batch arguments so cmd.exe cannot run any part of them", () => {
    // BatBadBut (CVE-2024-24576): cmd.exe ignores \" when the batch file
    // re-reads %*, so `"` is doubled instead and every argument is quoted.
    // `%` gets a guard that expands to nothing, so %PATH% stays literal.
    const line = onWindows("npm", [
      'say "a&b"',
      'x"&echo INJECTED&"',
      "C:\\dir\\",
      'a\\"b',
      "100%",
      "%PATH%",
      "a^b",
    ]).args.at(-1);
    expect(line).toBe(
      `""${join(nodeDir, "npm.cmd")}" "say ""a&b""" "x""&echo INJECTED&"""` +
        ` "C:\\dir\\\\" "a\\\\""b" "100%%cd:~,%" "%%cd:~,%PATH%%cd:~,%" "a^b""`,
    );
  });

  test("guards % in the batch file's own path", async () => {
    const dir = join(tmpDir, "%CD%");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "tool.cmd"), "");
    const target = resolveSpawnTarget(
      join(dir, "tool"),
      [],
      { cwd: tmpDir, env: {} },
      "win32",
    );
    expect(target.args.at(-1)).toBe(
      `""${join(tmpDir, "%%cd:~,%CD%%cd:~,%", "tool.cmd")}""`,
    );
  });

  test.each(["a\nb", "a\rb"])(
    "rejects a line break in a batch argument (%j)",
    (arg) => {
      expect(() => onWindows("npm", [arg])).toThrow(
        expect.objectContaining({
          constructor: ValidationError,
          field: COMMAND_LINE_BREAK_FIELD,
        }),
      );
    },
  );

  test("ignores undefined env entries when resolving case-insensitive Windows keys", () => {
    const env = {
      PATH: undefined,
      Path: nodeDir,
      PATHEXT: undefined,
      PathExt: ".COM;.EXE;.BAT;.CMD",
      COMSPEC: undefined,
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
    };

    expect(windowsEnvKey(env, "PATH")).toBe("Path");
    expect(windowsEnvKey({ PATH: undefined }, "PATH")).toBeUndefined();

    const augmented = augmentPathForNode(env, tmpDir, "win32");
    expect(augmented).toMatchObject({ Path: `${binDir};${nodeDir}` });
    expect("PATH" in augmented).toBe(false);

    const target = resolveSpawnTarget(
      "npm",
      ["run"],
      { cwd: tmpDir, env },
      "win32",
    );
    expect(target.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(target.args.at(-1)).toBe(`""${join(nodeDir, "npm.cmd")}" "run""`);
  });

  test("does not resolve an empty command string to a PATHEXT dotfile", async () => {
    await writeFile(join(nodeDir, ".cmd"), "");
    expect(onWindows("", ["x"])).toEqual({ command: "", args: ["x"] });
  });

  test("falls back to default PATHEXT and cmd.exe when those env vars are empty", () => {
    const target = resolveSpawnTarget(
      "npm",
      [],
      { cwd: tmpDir, env: { Path: nodeDir, PATHEXT: ";;", ComSpec: "" } },
      "win32",
    );
    expect(target.command).toBe("cmd.exe");
    expect(target.args.at(-1)).toBe(`""${join(nodeDir, "npm.cmd")}""`);
  });
});
