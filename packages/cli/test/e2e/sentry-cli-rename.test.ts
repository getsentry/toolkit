/**
 * The CLI run as `sentry-cli`, the way a v3 script that saved the v4 binary
 * under its old name runs it.
 */

import { spawnSync } from "node:child_process";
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

describe("run as sentry-cli", () => {
  test("says the command is now sentry and fails, even for --version", () => {
    const result = run(["--version"], "sentry-cli");

    expect(result.status).toBe(SENTRY_CLI_RENAMED_EXIT_CODE);
    expect(result.stderr).toBe(SENTRY_CLI_RENAMED_MESSAGE);
    expect(result.stdout).toBe("");
  });

  test("runs a hidden v3 alias as sentry", () => {
    const result = run(["releases", "--help"]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain("sentry-cli is now sentry");
  });
});
