/**
 * Slim glibc image E2E test
 *
 * Runs the standalone Linux glibc binary in a bare debian:stable-slim
 * container, as a CI job that installs the CLI with the install script does.
 * Slim images have glibc, libstdc++, and libgcc_s, but not libatomic, which
 * the official Linux builds of Node 25 and later link (see NODE_VERSION in
 * script/build.ts).
 */

import { spawnSync } from "node:child_process";
import { basename, dirname, resolve } from "node:path";
import { describe, expect, test } from "vitest";

/** debian:stable-slim, the multi-arch index. */
const IMAGE =
  "debian:stable-slim@sha256:a64d9dbf633e2a2503afac76be521dc25d9b5765150b30d31a3914d4ae969cab";

const binary = process.env["SENTRY_CLI_BINARY"];
const glibcBinary =
  process.platform === "linux" &&
  binary !== undefined &&
  /^sentry-linux-(x64|arm64)$/.test(basename(binary))
    ? resolve(binary)
    : undefined;

describe.runIf(glibcBinary)("standalone binary on debian:stable-slim", () => {
  test("runs with only the image's libraries", () => {
    const path = glibcBinary as string;
    const result = spawnSync(
      "docker",
      [
        "run",
        "--rm",
        "--env",
        "SENTRY_CLI_NO_TELEMETRY=1",
        "--volume",
        `${dirname(path)}:/dist-bin:ro`,
        IMAGE,
        `/dist-bin/${basename(path)}`,
        "--version",
      ],
      { encoding: "utf8" },
    );

    expect(result.error).toBeUndefined();
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  }, 120_000);
});
