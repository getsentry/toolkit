/**
 * sentry-cli v3 re-run E2E Tests
 *
 * Spawns the real CLI, which loads only the route the arguments name, to
 * check that a v3 command runs as its v4 command even when that command
 * lives in another route (`sourcemaps upload` runs `sourcemap upload`).
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runCli } from "../fixture.js";

let cwd: string;

describe("e2e: sentry-cli v3 re-run", () => {
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "sentry-v3-rerun-e2e-"));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  test(
    "`sourcemaps upload --rewrite` runs `sourcemap upload` (CLI-3YD)",
    { timeout: 60_000 },
    async () => {
      const result = await runCli(
        [
          "sourcemaps",
          "upload",
          "./missing",
          "--rewrite",
          "--release",
          "1.0.0",
          "--org",
          "acme",
          "--project",
          "web",
        ],
        {
          cwd,
          env: {
            SENTRY_AUTH_TOKEN: "sntrys_test",
            SENTRY_CONFIG_DIR: join(cwd, "config"),
            SENTRY_CLI_NO_TELEMETRY: "1",
          },
        },
      );
      expect(result.stderr).toContain("Running: ");
      expect(result.stderr).not.toContain("No flag registered");
      // `sourcemap upload` ran, and stopped at the directory check
      expect(result.stderr).toContain("Directory './missing' does not exist.");
    },
  );
});
