/**
 * installPackage hands package specs to the package manager without a shell,
 * so shell syntax in a spec (`>=`, `<`, `&`, `;`, `$()`, spaces) reaches it as
 * one argument (getsentry/toolkit#2581).
 *
 * The POSIX test runs a fake `npm` from PATH and reads back the argv it got.
 * The Windows test simulates win32 and checks the `cmd.exe` command line.
 */

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as ChildProcess from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installPackage } from "../../../../../src/lib/wizard/utils/clack/index.js";
import {
  NPM,
  PNPM,
} from "../../../../../src/lib/wizard/utils/package-manager.js";
import { TEST_TMP_DIR } from "../../../../constants.js";

vi.mock("node:child_process", async () => ({
  __esModule: true,
  ...(await vi.importActual<typeof ChildProcess>("node:child_process")),
}));

const mocks = vi.hoisted(() => ({ confirm: vi.fn() }));

vi.mock("@clack/prompts", () => ({
  confirm: mocks.confirm,
  isCancel: () => false,
  log: { info: vi.fn(), error: vi.fn() },
  outro: vi.fn(),
  spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
}));

/** Records the arguments it was started with, as JSON, in `$ARGV_FILE`. */
const FAKE_PACKAGE_MANAGER = `#!/usr/bin/env node
require("node:fs").writeFileSync(
  process.env.ARGV_FILE,
  JSON.stringify(process.argv.slice(2)),
);
`;

const PACKAGE_SPECS = [
  "my pkg",
  "pkg&echo injected",
  "pkg;echo injected",
  "pkg@$(echo injected)",
  "pkg@>=1 <2",
];

const PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(TEST_TMP_DIR, "install-package-argv-"));
});

afterEach(async () => {
  if (PLATFORM) {
    Object.defineProperty(process, "platform", PLATFORM);
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(tmpDir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("installPackage on POSIX", () => {
  test.each(PACKAGE_SPECS)("passes %j to npm as one argument", async (spec) => {
    const argvFile = join(tmpDir, "argv.json");
    const npm = join(tmpDir, "npm");
    await writeFile(npm, FAKE_PACKAGE_MANAGER);
    await chmod(npm, 0o755);
    vi.stubEnv("PATH", `${tmpDir}${delimiter}${process.env["PATH"] ?? ""}`);
    vi.stubEnv("ARGV_FILE", argvFile);

    await installPackage({
      alreadyInstalled: false,
      packageName: spec,
      askBeforeUpdating: false,
      packageManager: NPM,
    });

    expect(JSON.parse(await readFile(argvFile, "utf8"))).toEqual([
      "install",
      spec,
    ]);
  });
});

describe.skipIf(process.platform === "win32")("installPackage via Expo", () => {
  /** Put a fake `npx` on PATH and return the file it writes its argv to. */
  async function fakeNpx(): Promise<string> {
    const argvFile = join(tmpDir, "argv.json");
    const npx = join(tmpDir, "npx");
    await writeFile(npx, FAKE_PACKAGE_MANAGER);
    await chmod(npx, 0o755);
    vi.stubEnv("PATH", `${tmpDir}${delimiter}${process.env["PATH"] ?? ""}`);
    vi.stubEnv("ARGV_FILE", argvFile);
    return argvFile;
  }

  test("runs npx expo install, which picks the Expo SDK's version", async () => {
    const argvFile = await fakeNpx();

    await installPackage({
      alreadyInstalled: false,
      packageName: "@sentry/react-native",
      askBeforeUpdating: false,
      packageManager: NPM,
      viaExpo: true,
    });

    expect(JSON.parse(await readFile(argvFile, "utf8"))).toEqual([
      "expo",
      "install",
      "@sentry/react-native",
    ]);
  });

  test("passes the package manager's flags after --", async () => {
    const argvFile = await fakeNpx();

    await installPackage({
      alreadyInstalled: false,
      packageName: "@sentry/react-native",
      askBeforeUpdating: false,
      packageManager: PNPM,
      forceInstall: true,
      viaExpo: true,
    });

    expect(JSON.parse(await readFile(argvFile, "utf8"))).toEqual([
      "expo",
      "install",
      "@sentry/react-native",
      "--",
      "--ignore-workspace-root-check",
      "--force",
    ]);
  });
});

describe("installPackage when the package is already installed", () => {
  test.each([
    [false, "the latest version"],
    [true, "the version your Expo SDK expects"],
  ])("with viaExpo %s, asks to update it to %s", async (viaExpo, version) => {
    mocks.confirm.mockResolvedValue(false);

    await installPackage({
      alreadyInstalled: true,
      packageName: "@sentry/react-native",
      packageManager: NPM,
      viaExpo,
    });

    expect(mocks.confirm).toHaveBeenCalledWith({
      message: expect.stringContaining(`update it to ${version}?`),
    });
  });
});

describe("installPackage on Windows", () => {
  test("runs npm.cmd through cmd.exe with each argument quoted", async () => {
    const npmCmd = join(tmpDir, "npm.cmd");
    await writeFile(npmCmd, "");
    Object.defineProperty(process, "platform", { value: "win32" });
    vi.stubEnv("PATH", tmpDir);
    vi.stubEnv("PATHEXT", ".COM;.EXE;.BAT;.CMD");
    vi.stubEnv("ComSpec", "cmd.exe");
    const spawnSpy = vi.spyOn(ChildProcess, "spawn").mockImplementation(
      () =>
        ({
          stdout: { on: vi.fn() },
          stderr: { on: vi.fn() },
          on: vi.fn((event: string, callback: (code: number) => void) => {
            if (event === "close") {
              callback(0);
            }
          }),
        }) as unknown as ChildProcess.ChildProcess,
    );

    await installPackage({
      alreadyInstalled: false,
      packageName: "pkg@>=1 <2 & echo injected",
      askBeforeUpdating: false,
      packageManager: NPM,
    });

    expect(spawnSpy).toHaveBeenCalledWith(
      "cmd.exe",
      [
        "/d",
        "/e:ON",
        "/v:OFF",
        "/s",
        "/c",
        `""${npmCmd}" "install" "pkg@>=1 <2 & echo injected""`,
      ],
      expect.objectContaining({ windowsVerbatimArguments: true }),
    );
  });
});
