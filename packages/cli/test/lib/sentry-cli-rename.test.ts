import { describe, expect, test } from "vitest";
import {
  runsAsSentryCli,
  runsForwardedV3Command,
} from "../../src/lib/sentry-cli-rename.js";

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

describe("runsForwardedV3Command", () => {
  test.each([
    // The Xcode run script phase of sentry-wizard 9.1 and earlier
    [["debug-files", "upload", "--include-sources", "/build/dSYMs"]],
    [["debug-files", "upload", "/build/dSYMs"]],
    [["debug-files", "upload", "--auth-token", "T", "-o", "org", "./out"]],
    [["sourcemaps", "upload", "--validate", "./dist"]],
    [["--auth-token", "T", "debug-files", "upload", "./out"]],
    [["--url=https://sentry.example.com", "--quiet", "sourcemaps", "upload"]],
    [["--log-level", "debug", "debug-files", "upload", "--help"]],
    [["--org", "org", "--project", "app", "debug-files", "upload", "./out"]],
    [["-o", "org", "-p", "app", "sourcemaps", "upload", "./dist"]],
  ])("%j: yes", (args) => {
    expect(runsForwardedV3Command(args)).toBe(true);
  });

  test.each([
    [[]],
    [["--version"]],
    [["--help"]],
    [["debug-files"]],
    [["debug-files", "check", "./out"]],
    [["sourcemaps", "inject", "./dist"]],
    [["sourcemap", "upload", "./dist"]],
    [["upload-dif", "./out"]],
    [["releases", "new", "1.0.0"]],
    [["releases", "files", "1.0.0", "upload-sourcemaps", "./dist"]],
    [["issue", "list"]],
    [["login"]],
    // An unknown leading flag could take the command as its value
    [["--release", "1.0", "debug-files", "upload"]],
    [["--org", "debug-files", "upload"]],
    [["--quiet=1", "debug-files", "upload"]],
    [["--auth-token"]],
  ])("%j: no", (args) => {
    expect(runsForwardedV3Command(args)).toBe(false);
  });
});
