import { describe, expect, test } from "vitest";
import { runsAsSentryCli } from "../../src/lib/sentry-cli-rename.js";

describe("runsAsSentryCli", () => {
  test.each([
    ["sentry-cli", "/usr/local/bin/sentry"],
    ["/usr/local/bin/sentry-cli", "/usr/local/bin/sentry"],
    ["sentry", "/usr/local/bin/sentry-cli"],
    ["sentry", "/opt/bin/sentry-cli.exe"],
    ["SENTRY-CLI.EXE", "/opt/bin/sentry.exe"],
  ])("argv0 %s, execPath %s: yes", (argv0, execPath) => {
    expect(runsAsSentryCli(argv0, execPath)).toBe(true);
  });

  test.each([
    ["sentry", "/usr/local/bin/sentry"],
    ["node", "/usr/bin/node"],
    ["sentry-cli-wrapper", "/usr/local/bin/sentry"],
    ["/home/me/sentry-cli/bin/sentry", "/home/me/sentry-cli/bin/sentry"],
  ])("argv0 %s, execPath %s: no", (argv0, execPath) => {
    expect(runsAsSentryCli(argv0, execPath)).toBe(false);
  });
});
