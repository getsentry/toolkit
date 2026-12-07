/**
 * The CLI run as `sentry-cli`, the way a v3 script that saved the v4 binary
 * under its old name runs it, or runs the `sentry-cli` symlink of the
 * Homebrew formula or of the `@sentry/cli` npm package.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  SENTRY_CLI_RENAMED_EXIT_CODE,
  SENTRY_CLI_RENAMED_MESSAGE,
} from "../../src/lib/sentry-cli-rename.js";
import { getCliCommand } from "../fixture.js";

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
