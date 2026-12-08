import { describe, expect, test } from "vitest";
import { runsAsSentryCli } from "../../src/lib/sentry-cli-rename.js";

describe("runsAsSentryCli", () => {
  test.each([
    ["sentry-cli", "/usr/local/bin/sentry", "/usr/local/bin/sentry"],
    ["/usr/local/bin/sentry-cli", "/usr/local/bin/sentry", ""],
    ["sentry", "/usr/local/bin/sentry-cli", ""],
    ["sentry", "/opt/bin/sentry-cli.exe", ""],
    ["SENTRY-CLI.EXE", "/opt/bin/sentry.exe", ""],
    // npm's bin link for @sentry/cli's `sentry-cli`
    ["node", "/usr/bin/node", "/app/node_modules/.bin/sentry-cli"],
  ])("argv0 %s, execPath %s, script %s: yes", (argv0, execPath, script) => {
    expect(runsAsSentryCli(argv0, execPath, script)).toBe(true);
  });

  test.each([
    ["sentry", "/usr/local/bin/sentry", "/usr/local/bin/sentry"],
    ["node", "/usr/bin/node", "/app/node_modules/.bin/sentry"],
    ["node", "/usr/bin/node", "/app/node_modules/@sentry/cli/dist/bin.cjs"],
    ["sentry-cli-wrapper", "/usr/local/bin/sentry", ""],
    [
      "/home/me/sentry-cli/bin/sentry",
      "/home/me/sentry-cli/bin/sentry",
      "/home/me/sentry-cli/bin/sentry",
    ],
  ])("argv0 %s, execPath %s, script %s: no", (argv0, execPath, script) => {
    expect(runsAsSentryCli(argv0, execPath, script)).toBe(false);
  });
});
