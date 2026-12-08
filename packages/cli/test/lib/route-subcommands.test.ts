/**
 * Tests for interceptSubcommand in list-command.ts.
 */

import { run } from "@stricli/core";
import { describe, expect, test } from "vitest";
// Registers the CLI route map that subcommand names are read from.
import { app } from "../../src/app.js";
import type { SentryContext } from "../../src/context.js";
import { EXIT } from "../../src/lib/errors.js";
import { interceptSubcommand } from "../../src/lib/list-command.js";
import { useTestConfigDir } from "../helpers.js";

function makeStderr(): { write(s: string): void; output: string } {
  let output = "";
  return {
    write(s: string) {
      output += s;
    },
    get output() {
      return output;
    },
  };
}

describe("interceptSubcommand", () => {
  test("returns undefined and writes hint for known subcommand", () => {
    const stderr = makeStderr();
    const result = interceptSubcommand("list", stderr, "project");
    expect(result).toBeUndefined();
    expect(stderr.output).toContain("Tip:");
    expect(stderr.output).toContain("sentry project list");
  });

  test("returns target unchanged for normal project names", () => {
    const stderr = makeStderr();
    const result = interceptSubcommand("my-project", stderr, "project");
    expect(result).toBe("my-project");
    expect(stderr.output).toBe("");
  });

  test("returns target unchanged for org/project patterns", () => {
    const stderr = makeStderr();
    const result = interceptSubcommand("sentry/cli", stderr, "issue");
    expect(result).toBe("sentry/cli");
    expect(stderr.output).toBe("");
  });

  test("returns undefined/empty unchanged (no hint)", () => {
    const stderr = makeStderr();
    expect(interceptSubcommand(undefined, stderr, "project")).toBeUndefined();
    expect(stderr.output).toBe("");

    expect(interceptSubcommand("", stderr, "project")).toBe("");
    expect(stderr.output).toBe("");
  });

  test("treats the `ls` alias like `list`", () => {
    const stderr = makeStderr();
    expect(interceptSubcommand("ls", stderr, "release")).toBeUndefined();
    expect(stderr.output).toContain("sentry release ls");
  });

  test.each([
    ["propose-version", "release", "propose-version"],
    ["finalize", "release", "finalize"],
    // `new` is the standard alias of `create`, which the error names
    ["new", "release", "create"],
    ["view", "issue", "view"],
    ["explain", "issue", "explain"],
  ])(
    "rejects %s, a %s subcommand other than list",
    (name, route, canonical) => {
      const stderr = makeStderr();
      // The command prefix depends on how the CLI was started (`npx -y sentry`)
      expect(() => interceptSubcommand(name, stderr, route)).toThrow(
        new RegExp(
          `^"${name}" is a subcommand of .*sentry ${route}; the plural alias only lists\\. Run: .*sentry ${route} ${canonical}$`,
        ),
      );
      expect(stderr.output).toBe("");
    },
  );

  test("does not intercept subcommands from unrelated routes", () => {
    const stderr = makeStderr();
    // "explain" is a subcommand of "issue" but not "project"
    const result = interceptSubcommand("explain", stderr, "project");
    expect(result).toBe("explain");
    expect(stderr.output).toBe("");
  });

  test("only intercepts subcommands of the specified route", () => {
    const stderr = makeStderr();
    // "login" is a subcommand of "auth", not "project"
    const result = interceptSubcommand("login", stderr, "project");
    expect(result).toBe("login");
    expect(stderr.output).toBe("");
  });
});

describe("plural alias with a subcommand", () => {
  useTestConfigDir("route-subcommands-");

  test("`releases propose-version` fails instead of listing releases", async () => {
    let stdout = "";
    let stderr = "";
    const write = (data: string) => (stderr += data);
    const context = {
      process: { ...process, exitCode: undefined, stderr: { write } },
      env: { ...process.env, SENTRY_AUTH_TOKEN: "sntrys_test" },
      cwd: process.cwd(),
      stdout: { write: (data: string) => (stdout += data) },
      stderr: { write },
      stdin: process.stdin,
    } as unknown as SentryContext;

    await run(app, ["releases", "propose-version"], context);

    expect(context.process.exitCode).toBe(EXIT.VALIDATION);
    expect(stdout).toBe("");
    expect(stderr).toContain("sentry release propose-version");
  });
});
