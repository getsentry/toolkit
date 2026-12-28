import { describe, expect, test } from "vitest";
import {
  runsAsSentryCli,
  SENTRY_CLI_SHIM_ARG,
  SENTRY_CLI_WARNING,
  warnWhenRunAsSentryCli,
} from "../../src/lib/sentry-cli-compat.js";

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

describe("warnWhenRunAsSentryCli", () => {
  function fakeProcess(argv0: string, argv: string[]) {
    const written: string[] = [];
    const proc = {
      argv: ["/usr/local/bin/sentry", "/usr/local/bin/sentry", ...argv],
      argv0,
      execPath: "/usr/local/bin/sentry",
      stderr: { write: (text: string) => written.push(text) },
    };
    return { proc, written };
  }

  test("warns as sentry-cli and keeps the arguments", () => {
    const { proc, written } = fakeProcess("sentry-cli", ["releases", "list"]);

    warnWhenRunAsSentryCli(proc);

    expect(written).toEqual([SENTRY_CLI_WARNING]);
    expect(proc.argv.slice(2)).toEqual(["releases", "list"]);
  });

  test("warns from the install script's sentry-cli and drops its argument", () => {
    const { proc, written } = fakeProcess("sentry", [
      SENTRY_CLI_SHIM_ARG,
      "--version",
    ]);

    warnWhenRunAsSentryCli(proc);

    expect(written).toEqual([SENTRY_CLI_WARNING]);
    expect(proc.argv.slice(2)).toEqual(["--version"]);
  });

  test("does nothing as sentry", () => {
    const { proc, written } = fakeProcess("sentry", ["releases", "list"]);

    warnWhenRunAsSentryCli(proc);

    expect(written).toEqual([]);
    expect(proc.argv.slice(2)).toEqual(["releases", "list"]);
  });

  test("the warning is one line", () => {
    expect(SENTRY_CLI_WARNING.trimEnd()).not.toContain("\n");
  });
});
