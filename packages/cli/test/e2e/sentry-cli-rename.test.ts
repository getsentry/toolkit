/**
 * The CLI run as `sentry-cli`, the way a v3 script that saved the v4 binary
 * under its old name runs it, or runs the `sentry-cli` symlink of the
 * Homebrew formula or of the `@sentry/cli` npm package, or the `sentry-cli`
 * script of the install script.
 */

import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import {
  SENTRY_CLI_FORWARDED_WARNING,
  SENTRY_CLI_RENAMED_EXIT_CODE,
  SENTRY_CLI_RENAMED_MESSAGE,
  SENTRY_CLI_SHIM_ARG,
} from "../../src/lib/sentry-cli-rename.js";
import { shellQuote } from "../../src/lib/utils.js";
import { getCliCommand } from "../fixture.js";
import { cleanupTestDir, createTestConfigDir } from "../helpers.js";
import {
  apiRoutes,
  TEST_ORG,
  TEST_PROJECT,
  TEST_TOKEN,
} from "../mocks/routes.js";
import { createMockServer, type MockServer } from "../mocks/server.js";
import { createUploadStore, type UploadStore } from "../mocks/upload-store.js";

const cliDir = join(import.meta.dirname, "../..");

function run(args: string[], argv0?: string) {
  const [bin, ...binArgs] = getCliCommand();
  return spawnSync(bin, [...binArgs, ...args], {
    cwd: cliDir,
    env: { ...process.env, SENTRY_CLI_NO_TELEMETRY: "1" },
    encoding: "utf8",
    ...(argv0 ? { argv0 } : {}),
  });
}

/**
 * Run the CLI through a symlink named `sentry-cli`: to the binary, or to the
 * script that Node runs, as npm's bin links do.
 */
function runThroughLink(args: string[]) {
  const command = getCliCommand();
  const dir = mkdtempSync(join(tmpdir(), "sentry-cli-link-"));
  try {
    const link = join(dir, "sentry-cli");
    symlinkSync(command.at(-1) as string, link);
    const [bin, ...binArgs] = [...command.slice(0, -1), link];
    return spawnSync(bin, [...binArgs, ...args], {
      cwd: cliDir,
      env: { ...process.env, SENTRY_CLI_NO_TELEMETRY: "1" },
      encoding: "utf8",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("run as sentry-cli", () => {
  test("says the command is now sentry and fails, even for --version", () => {
    const result = run(["--version"], "sentry-cli");

    expect(result.status).toBe(SENTRY_CLI_RENAMED_EXIT_CODE);
    expect(result.stderr).toBe(SENTRY_CLI_RENAMED_MESSAGE);
    expect(result.stdout).toBe("");
  });

  // Symlinks need extra rights on Windows.
  test.skipIf(process.platform === "win32")(
    "says the command is now sentry through a sentry-cli symlink",
    () => {
      const result = runThroughLink(["--version"]);

      expect(result.status).toBe(SENTRY_CLI_RENAMED_EXIT_CODE);
      expect(result.stderr).toBe(SENTRY_CLI_RENAMED_MESSAGE);
      expect(result.stdout).toBe("");
    },
  );

  test("says the command is now sentry from the install script's sentry-cli", () => {
    const result = run([SENTRY_CLI_SHIM_ARG, "--version"]);

    expect(result.status).toBe(SENTRY_CLI_RENAMED_EXIT_CODE);
    expect(result.stderr).toBe(SENTRY_CLI_RENAMED_MESSAGE);
    expect(result.stdout).toBe("");
  });

  test.each([
    ["releases", "new", "1.0.0"],
    ["sourcemaps", "inject", "./dist"],
    ["debug-files", "check", "./out"],
  ])("still says the command is now sentry for %s %s", (...args) => {
    const result = run(args, "sentry-cli");

    expect(result.status).toBe(SENTRY_CLI_RENAMED_EXIT_CODE);
    expect(result.stderr).toBe(SENTRY_CLI_RENAMED_MESSAGE);
  });

  test.each([
    {
      name: "argv0",
      args: ["debug-files", "upload", "--help"],
      argv0: "sentry-cli",
    },
    {
      name: "install script",
      args: [SENTRY_CLI_SHIM_ARG, "sourcemaps", "upload", "--help"],
    },
  ])(
    "runs a v3 upload command as sentry, with a warning ($name)",
    ({ args, argv0 }) => {
      const result = run(args, argv0);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toBe(SENTRY_CLI_FORWARDED_WARNING);
      expect(result.stdout).toContain("upload");
    },
  );

  test("runs as sentry when the first argument is sentry-cli", () => {
    const result = run(["sentry-cli"]);

    expect(result.stderr).not.toContain("sentry-cli is now sentry");
  });

  test("runs a hidden v3 alias as sentry", () => {
    const result = run(["releases", "--help"]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain("sentry-cli is now sentry");
  });
});

/**
 * The Xcode run script phase that sentry-wizard 9.1 and earlier added
 * (`src/apple/templates.ts` at v9.1.0), with upload of sources and the
 * Homebrew path. A failed upload prints a warning and the build goes on.
 */
const WIZARD_9_1_PHASE = `# This script is responsible for uploading debug symbols and source context for Sentry.
if [[ "$(uname -m)" == arm64 ]]; then
  export PATH="/opt/homebrew/bin:$PATH"
fi

if which sentry-cli >/dev/null; then
  export SENTRY_ORG=${TEST_ORG}
  export SENTRY_PROJECT=${TEST_PROJECT}
  ERROR=$(sentry-cli debug-files upload --include-sources "$DWARF_DSYM_FOLDER_PATH" 2>&1 >/dev/null)
  if [ ! $? -eq 0 ]; then
    echo "warning: sentry-cli - $ERROR"
  fi
else
  echo "warning: sentry-cli not installed, download from https://github.com/getsentry/sentry-cli/releases"
fi
`;

/** A debug file with a known debug ID (see symbolication.test.ts). */
const LIBCRASH = join(
  import.meta.dirname,
  "../fixtures/symbolication/libcrash.so",
);
const LIBCRASH_DEBUG_ID = "9aff09cf-f6b3-7516-1d8f-a743dadbd154";

/**
 * Put a `sentry-cli` in `dir` that runs the CLI through a link named
 * `sentry-cli`: the binary's own, as Homebrew's, or the script's, run by
 * Node as an npm bin link is.
 */
function installSentryCli(dir: string): void {
  const command = getCliCommand();
  const script = command.at(-1) as string;
  if (command.length === 1) {
    symlinkSync(script, join(dir, "sentry-cli"));
    return;
  }
  const linkDir = join(dir, "link");
  mkdirSync(linkDir);
  symlinkSync(script, join(linkDir, "sentry-cli"));
  const [bin, ...binArgs] = command.slice(0, -1);
  const node = bin === "node" ? process.execPath : (bin as string);
  const words = [node, ...binArgs, join(linkDir, "sentry-cli")].map(shellQuote);
  writeFileSync(
    join(dir, "sentry-cli"),
    `#!/bin/sh\nexec ${words.join(" ")} "$@"\n`,
    { mode: 0o755 },
  );
}

describe.skipIf(process.platform === "win32")(
  "v3 build steps that run sentry-cli",
  () => {
    let workDir: string;
    let configDir: string;
    let store: UploadStore;
    let mockServer: MockServer;

    beforeEach(async () => {
      workDir = mkdtempSync(join(tmpdir(), "sentry-cli-phase-"));
      configDir = await createTestConfigDir("e2e-sentry-cli-phase-");
      store = createUploadStore();
      mockServer = createMockServer([...store.routes, ...apiRoutes], {
        validTokens: [TEST_TOKEN],
      });
      await mockServer.start();
      mkdirSync(join(workDir, "bin"));
      installSentryCli(join(workDir, "bin"));
      mkdirSync(join(workDir, "dSYMs"));
      copyFileSync(LIBCRASH, join(workDir, "dSYMs", "libcrash.so"));
      return async () => {
        mockServer.stop();
        rmSync(workDir, { recursive: true, force: true });
        await cleanupTestDir(configDir);
      };
    });

    /**
     * Run `command` in bash, which is `/bin/sh` on macOS and runs Xcode's
     * script phases, with only `sentry-cli` and the system on PATH. Not
     * `spawnSync`, which would block the mock server.
     */
    function sh(
      command: string,
      env: Record<string, string> = {},
    ): Promise<{ status: number | null; stdout: string; stderr: string }> {
      const child = spawn("/bin/bash", ["-c", command], {
        cwd: workDir,
        env: {
          PATH: `${join(workDir, "bin")}:/usr/bin:/bin`,
          HOME: workDir,
          SENTRY_CONFIG_DIR: configDir,
          SENTRY_URL: mockServer.url,
          SENTRY_CLI_NO_TELEMETRY: "1",
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (data: Buffer) => {
        stdout += data;
      });
      child.stderr.on("data", (data: Buffer) => {
        stderr += data;
      });
      return new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });
    }

    test("the sentry-wizard 9.1 Xcode phase uploads the dSYMs", async () => {
      const result = await sh(WIZARD_9_1_PHASE, {
        SENTRY_AUTH_TOKEN: TEST_TOKEN,
        DWARF_DSYM_FOLDER_PATH: join(workDir, "dSYMs"),
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout, result.stderr).not.toContain("warning:");
      expect(store.difs.map((dif) => dif.debugId)).toContain(LIBCRASH_DEBUG_ID);
    });

    test("a v3 flag runs as its v4 equivalent", async () => {
      const result = await sh(
        `sentry-cli debug-files upload --auth-token ${TEST_TOKEN} --org ${TEST_ORG} --project ${TEST_PROJECT} ./dSYMs`,
      );

      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain(SENTRY_CLI_FORWARDED_WARNING);
      expect(result.stderr).toContain("this is sentry-cli v3 syntax");
      expect(store.difs.map((dif) => dif.debugId)).toContain(LIBCRASH_DEBUG_ID);
    });
  },
);
