/**
 * Tests for `sentry react-native xcode` mode selection.
 *
 * The build-script spawn, sourcemap upload, org/project resolution, and debug-id
 * injection are mocked so the three modes (need-Xcode error, debug passthrough,
 * release wrap+upload) can be exercised off-device.
 */

import { type SpawnSyncOptions, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SentryContext } from "../../../../src/context.js";
import { xcodeCommand } from "../../../../src/commands/sourcemap/react-native/xcode.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as sourcemaps from "../../../../src/lib/api/sourcemaps.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../../src/lib/resolve-target.js";
import { loadCommand, at } from "../../../helpers.js";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawnSync: vi.fn(() => ({
      status: 0,
      stdout: "",
      stderr: "",
      pid: 1,
      output: [],
      signal: null,
    })),
  };
});

const spawnMock = vi.mocked(spawnSync);

let dir: string;
let script: string;

function createContext(env: NodeJS.ProcessEnv) {
  return {
    stdout: { write: () => true },
    stderr: { write: () => true },
    cwd: dir,
    env,
    process: { ...process, execPath: "/usr/bin/sentry", exitCode: undefined },
  } satisfies Partial<SentryContext>;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rn-xcode-"));
  script = join(dir, "react-native-xcode.sh");
  writeFileSync(script, "#!/bin/sh\ntrue\n");
  spawnMock.mockClear();
  vi.spyOn(resolveTarget, "resolveOrgAndProject").mockResolvedValue({
    orgDisplay: "acme",
    projectDisplay: "mobile",
    org: "acme",
    project: "mobile",
  });
  vi.spyOn(sourcemaps, "uploadSourcemaps").mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function runXcode(env: NodeJS.ProcessEnv, flags = {}): Promise<void> {
  const func = await loadCommand(xcodeCommand);
  await func.call(createContext(env), { "build-script": script, ...flags });
}

describe("react-native xcode", () => {
  test("errors when not run from Xcode", async () => {
    await expect(runXcode({})).rejects.toThrow(/from Xcode/);
  });

  test("debug build just runs the script (no upload)", async () => {
    await runXcode({ CONFIGURATION: "Debug" });
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(at(spawnMock.mock.calls, 0)[0]).toBe(script);
    expect(sourcemaps.uploadSourcemaps).not.toHaveBeenCalled();
  });

  test("a simulator build times out when the packager never answers", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new TypeError("fetch failed"));
    const run = expect(
      runXcode(
        { CONFIGURATION: "Debug", PLATFORM_NAME: "iphonesimulator" },
        { "allow-fetch": true, "fetch-from": "http://127.0.0.1:8081/" },
      ),
    ).rejects.toMatchObject({
      name: "TimeoutError",
      hint: expect.stringContaining("http://127.0.0.1:8081"),
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(10_000);
    await run;
    expect(sourcemaps.uploadSourcemaps).not.toHaveBeenCalled();
  });

  test("release build wraps, reads the report, and uploads", async () => {
    const bundle = join(dir, "main.jsbundle");
    const map = join(dir, "main.jsbundle.map");
    // The wrapped build "produces" a report pointing at the bundle + sourcemap.
    spawnMock.mockImplementation(
      (
        _cmd: string,
        _args: readonly string[] | undefined,
        spawnOpts?: SpawnSyncOptions,
      ) => {
        const reportPath = spawnOpts?.env?.["SENTRY_RN_SOURCEMAP_REPORT"];
        if (reportPath) {
          writeFileSync(
            reportPath,
            JSON.stringify({
              packager_bundle_path: bundle,
              packager_sourcemap_path: map,
            }),
          );
        }
        return {
          status: 0,
          stdout: "",
          stderr: "",
          pid: 1,
          output: [],
          signal: null,
        };
      },
    );

    // The sourcemap already carries a debug id (from the Metro plugin).
    writeFileSync(map, JSON.stringify({ version: 3, debugId: "dead-beef" }));

    await runXcode({
      CONFIGURATION: "Release",
      SENTRY_RELEASE: "app@1.0.0",
      SENTRY_DIST: "42",
    });

    // Non-SEA (npm) run: NODE_BINARY must re-invoke the CLI via a shim, not
    // plain node, so RN re-enters the wrapper.
    const wrapEnv = at(spawnMock.mock.calls, 0)[2]?.env;
    expect(wrapEnv?.["NODE_BINARY"]).toMatch(/sentry-rn-node\.sh$/);
    expect(wrapEnv?.["__SENTRY_RN_WRAP_XCODE_CALL"]).toBe("1");

    expect(sourcemaps.uploadSourcemaps).toHaveBeenCalledTimes(1);
    const opts = at(vi.mocked(sourcemaps.uploadSourcemaps).mock.calls, 0)[0];
    expect(opts).toMatchObject({
      org: "acme",
      project: "mobile",
      release: "app@1.0.0",
      dist: "42",
    });
    expect(opts.files.map((f) => f.url)).toEqual([
      "~/main.jsbundle",
      "~/main.jsbundle.map",
    ]);
    // The debug id comes from the sourcemap — the bundle is never mutated.
    expect(opts.files.every((f) => f.debugId === "dead-beef")).toBe(true);
  });

  test("uploads sources under the project root as relative paths", async () => {
    // Xcode runs the command from `ios/`; the project root is its parent.
    const ios = join(dir, "ios");
    mkdirSync(ios);
    const bundle = join(dir, "main.jsbundle");
    const map = join(dir, "main.jsbundle.map");
    const sources = [
      `${dir}/App.tsx`,
      `${dir}/node_modules/react-native/index.js`,
      "/elsewhere/lib.js",
    ];
    writeFileSync(
      map,
      JSON.stringify({ version: 3, debugId: "dead-beef", sources }),
    );
    spawnMock.mockImplementation(
      (
        _cmd: string,
        _args: readonly string[] | undefined,
        spawnOpts?: SpawnSyncOptions,
      ) => {
        const reportPath = spawnOpts?.env?.["SENTRY_RN_SOURCEMAP_REPORT"];
        if (reportPath) {
          writeFileSync(
            reportPath,
            JSON.stringify({
              packager_bundle_path: bundle,
              packager_sourcemap_path: map,
            }),
          );
        }
        return {
          status: 0,
          stdout: "",
          stderr: "",
          pid: 1,
          output: [],
          signal: null,
        };
      },
    );

    const func = await loadCommand(xcodeCommand);
    await func.call(
      {
        ...createContext({
          CONFIGURATION: "Release",
          SENTRY_RELEASE: "app@1.0.0",
        }),
        cwd: ios,
      },
      { "build-script": script },
    );

    const opts = at(vi.mocked(sourcemaps.uploadSourcemaps).mock.calls, 0)[0];
    const uploaded = opts.files.find((f) => f.type === "source_map");
    expect(
      JSON.parse(uploaded?.content?.toString("utf-8") ?? "{}").sources,
    ).toEqual([
      "App.tsx",
      "node_modules/react-native/index.js",
      "/elsewhere/lib.js",
    ]);
    // Only the uploaded copy is rewritten.
    expect(JSON.parse(readFileSync(map, "utf-8")).sources).toEqual(sources);
  });

  test("does not upload when the wrapped build fails", async () => {
    spawnMock.mockReturnValue({
      status: 1,
      stdout: "",
      stderr: "",
      pid: 1,
      output: [],
      signal: null,
    });
    await runXcode({ CONFIGURATION: "Release" });
    expect(sourcemaps.uploadSourcemaps).not.toHaveBeenCalled();
  });

  test.each([
    ["missing", 0],
    ["missing", 7],
    ["malformed", 0],
    ["malformed", 7],
  ] as const)(
    "skips upload for a %s report and preserves build status %i",
    async (reportState, status) => {
      spawnMock.mockImplementation(
        (
          _cmd: string,
          _args: readonly string[] | undefined,
          spawnOpts?: SpawnSyncOptions,
        ) => {
          const reportPath = spawnOpts?.env?.["SENTRY_RN_SOURCEMAP_REPORT"];
          if (reportPath) {
            if (reportState === "missing") {
              rmSync(reportPath);
            } else {
              writeFileSync(reportPath, '{"packager_bundle_path":');
            }
          }
          return {
            status,
            stdout: "",
            stderr: "",
            pid: 1,
            output: [],
            signal: null,
          };
        },
      );

      const ctx = createContext({ CONFIGURATION: "Release" });
      const func = await loadCommand(xcodeCommand);
      await func.call(ctx, { "build-script": script });

      expect(ctx.process.exitCode).toBe(status === 0 ? undefined : status);
      expect(sourcemaps.uploadSourcemaps).not.toHaveBeenCalled();
    },
  );

  test("warns and skips upload when the build produced no sourcemaps", async () => {
    spawnMock.mockImplementation(
      (
        _cmd: string,
        _args: readonly string[] | undefined,
        spawnOpts?: SpawnSyncOptions,
      ) => {
        const reportPath = spawnOpts?.env?.["SENTRY_RN_SOURCEMAP_REPORT"];
        if (reportPath) {
          writeFileSync(reportPath, "{}");
        }
        return {
          status: 0,
          stdout: "",
          stderr: "",
          pid: 1,
          output: [],
          signal: null,
        };
      },
    );
    await runXcode({ CONFIGURATION: "Release" });
    expect(sourcemaps.uploadSourcemaps).not.toHaveBeenCalled();
  });

  describe("build script selection", () => {
    // The Xcode build phase runs in ios/, next to ../node_modules.
    let ios: string;
    let defaultScript: string;

    function writeExecutable(path: string): void {
      writeFileSync(path, "#!/bin/sh\ntrue\n", { mode: 0o755 });
    }

    beforeEach(() => {
      ios = join(dir, "ios");
      mkdirSync(ios);
      const scripts = join(dir, "node_modules/react-native/scripts");
      mkdirSync(scripts, { recursive: true });
      defaultScript = join(scripts, "react-native-xcode.sh");
      writeExecutable(defaultScript);
    });

    async function runDebug(
      flags: { "build-script"?: string },
      ...args: string[]
    ) {
      const ctx = { ...createContext({ CONFIGURATION: "Debug" }), cwd: ios };
      const func = await loadCommand(xcodeCommand);
      await func.call(ctx, flags, ...args);
      return at(spawnMock.mock.calls, 0);
    }

    test("v3 form: takes a leading executable positional as the script", async () => {
      const custom = join(ios, "custom-build.sh");
      writeExecutable(custom);
      const [cmd, args] = await runDebug({}, "custom-build.sh", "extra");
      expect(cmd).toBe(custom);
      expect(args).toEqual(["extra"]);
    });

    test("v4 form: --build-script, with positionals passed to the script", async () => {
      const [cmd, args] = await runDebug(
        { "build-script": script },
        "index.js",
        "extra",
      );
      expect(cmd).toBe(script);
      expect(args).toEqual(["index.js", "extra"]);
    });

    test("--build-script wins over a leading executable positional", async () => {
      writeExecutable(join(ios, "custom-build.sh"));
      const [cmd, args] = await runDebug(
        { "build-script": script },
        "custom-build.sh",
      );
      expect(cmd).toBe(script);
      expect(args).toEqual(["custom-build.sh"]);
    });

    test("passes a non-executable file through to the default script", async () => {
      // An entry file, which RN's script takes as its first argument.
      writeFileSync(join(ios, "index.js"), "");
      const [cmd, args] = await runDebug({}, "index.js");
      expect(cmd).toBe(defaultScript);
      expect(args).toEqual(["index.js"]);
    });
  });
});
