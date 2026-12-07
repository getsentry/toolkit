/**
 * The v4 command that argument errors name for sentry-cli v3 syntax.
 *
 * The cases come from CLI-3YD (`invalid_argument`) telemetry: v3 command
 * lines that v4 rejects. Each still fails with its exit code; the error only
 * adds what to run instead.
 */

import { homedir } from "node:os";
import { ExitCode, run } from "@stricli/core";
import { afterEach, describe, expect, test, vi } from "vitest";
// Registers the route map that route names are read from.
import { app } from "../../src/app.js";
import { PLURAL_TO_SINGULAR } from "../../src/app-root.js";
import { getInvocationCommand } from "../../src/lib/app-identity.js";
import { EXIT } from "../../src/lib/errors.js";
import {
  findV4Equivalent,
  type V4Equivalent,
} from "../../src/lib/v3-equivalents.js";
import { useTestConfigDir } from "../helpers.js";

/** `findV4Equivalent` as the argument error calls it, with `sentry` as the program. */
function equivalent(
  args: string[],
  extraPositional = false,
): V4Equivalent | undefined {
  const found = findV4Equivalent(args, {
    pluralAliases: PLURAL_TO_SINGULAR,
    extraPositional,
  });
  // The program is `npx -y sentry` when the tests run through npx
  const program = getInvocationCommand();
  return (
    found && {
      ...found,
      commands: found.commands.map((c) => c.replace(program, "sentry")),
    }
  );
}

describe("findV4Equivalent", () => {
  describe("releases <subcommand>", () => {
    test.each([
      [["releases", "new", "1.0.0"], "sentry release create 1.0.0"],
      [["releases", "finalize", "1.0.0"], "sentry release finalize 1.0.0"],
      [
        ["releases", "set-commits", "1.0.0", "--auto"],
        "sentry release set-commits 1.0.0 --auto",
      ],
      [
        ["releases", "set-commits", "1.0.0", "-c", "acme/web@abc123"],
        "sentry release set-commits 1.0.0 --commit acme/web@abc123",
      ],
      [["releases", "info", "1.0.0"], "sentry release view 1.0.0"],
      [
        ["releases", "new", "1.0.0", "--finalize", "--url", "https://x.test/1"],
        "sentry release create 1.0.0 --finalize --url https://x.test/1",
      ],
      [
        [
          "releases",
          "deploys",
          "1.0.0",
          "new",
          "-e",
          "production",
          "-n",
          "web",
        ],
        "sentry release deploy 1.0.0 production web",
      ],
      [
        ["releases", "deploys", "1.0.0", "new", "-u", "https://ci.test/42"],
        "sentry release deploy 1.0.0 <environment> --url https://ci.test/42",
      ],
      [
        ["releases", "deploys", "1.0.0", "list"],
        "sentry release deploys 1.0.0",
      ],
      [
        ["releases", "deploys", "list", "1.0.0"],
        "sentry release deploys 1.0.0",
      ],
    ])("%j → %s", (args, command) => {
      expect(equivalent(args, true)).toEqual({
        commands: [command],
        notes: [],
      });
    });

    test("releases files upload-sourcemaps becomes sourcemap upload --release", () => {
      expect(
        equivalent(
          [
            "releases",
            "files",
            "1.0.0",
            "upload-sourcemaps",
            "./dist",
            "--url-prefix",
            "~/static/js",
            "--rewrite",
          ],
          true,
        ),
      ).toEqual({
        commands: [
          "sentry sourcemap upload ./dist --url-prefix '~/static/js' --release 1.0.0",
        ],
        notes: ["--rewrite is the default in v4; dropped."],
      });
    });

    test("one sourcemap upload per path", () => {
      expect(
        equivalent(
          ["releases", "files", "1.0.0", "upload-sourcemaps", "./a", "./b"],
          true,
        ),
      ).toEqual({
        commands: [
          "sentry sourcemap upload ./a --release 1.0.0",
          "sentry sourcemap upload ./b --release 1.0.0",
        ],
        notes: ["v4 uploads one directory per run."],
      });
    });

    test.each([["list"], ["upload", "./app.js"]])(
      "releases files %s has no v4 command",
      (...action) => {
        const found = equivalent(
          ["releases", "files", "1.0.0", ...action],
          true,
        );
        expect(found?.commands).toEqual([]);
        expect(found?.notes[0]).toContain(
          "sourcemap upload <directory> --release 1.0.0",
        );
      },
    );

    test("quotes words the shell would change", () => {
      expect(
        equivalent(["releases", "new", "my app@1.0"], true)?.commands,
      ).toEqual(["sentry release create 'my app@1.0'"]);
    });
  });

  describe("releases -o / -p", () => {
    test.each([
      [["releases", "-p", "web"], "sentry release list web"],
      [["releases", "-o", "acme"], "sentry release list acme/"],
      [["releases", "-o", "acme", "-p", "web"], "sentry release list acme/web"],
      [
        ["releases", "-o", "acme", "-p", "web", "new", "1.0.0"],
        "sentry release create acme/1.0.0 -p web",
      ],
      [
        ["releases", "--org", "acme", "--project", "web", "finalize", "1.0.0"],
        "sentry release finalize acme/1.0.0",
      ],
      [
        [
          "releases",
          "deploys",
          "1.0.0",
          "new",
          "--org",
          "acme",
          "--project",
          "web",
          "--env",
          "prod",
        ],
        "sentry release deploy acme/1.0.0 prod",
      ],
    ])("%j → %s", (args, command) => {
      expect(equivalent(args)).toEqual({ commands: [command], notes: [] });
    });
  });

  describe("v3 global flags", () => {
    test("--auth-token becomes SENTRY_AUTH_TOKEN, without echoing the token", () => {
      const found = equivalent([
        "debug-files",
        "upload",
        "--auth-token",
        "sntrys_secret",
        "./build",
      ]);
      expect(found).toEqual({
        commands: [
          "SENTRY_AUTH_TOKEN=<token> sentry debug-files upload ./build",
        ],
        notes: [
          "v4 has no --auth-token flag; it reads the token from SENTRY_AUTH_TOKEN.",
        ],
      });
      expect(JSON.stringify(found)).not.toContain("sntrys_secret");
    });

    test("--url before the command becomes SENTRY_URL", () => {
      expect(
        equivalent([
          "--url",
          "https://sentry.example.com",
          "releases",
          "new",
          "1.0.0",
        ]),
      ).toEqual({
        commands: [
          "SENTRY_URL=https://sentry.example.com sentry release create 1.0.0",
        ],
        notes: ["v4 reads the Sentry URL from SENTRY_URL, not --url."],
      });
    });

    test("--url after a command without its own --url becomes SENTRY_URL", () => {
      expect(
        equivalent([
          "debug-files",
          "upload",
          "--url",
          "https://sentry.example.com",
          "./build",
        ])?.commands,
      ).toEqual([
        "SENTRY_URL=https://sentry.example.com sentry debug-files upload ./build",
      ]);
    });

    test("command flags before the command move after it", () => {
      expect(
        equivalent(["--release", "1.0.0", "sourcemaps", "upload", "./dist"]),
      ).toEqual({
        commands: ["sentry sourcemap upload ./dist --release 1.0.0"],
        notes: ["v4 reads command flags only after the command."],
      });
      expect(equivalent(["-c", "next", "issues", "list"])?.commands).toEqual([
        "sentry issue list -c next",
      ]);
    });

    test("v4 global flags before the command stay", () => {
      expect(
        equivalent([
          "--log-level",
          "debug",
          "--auth-token",
          "x",
          "release",
          "list",
        ])?.commands,
      ).toEqual([
        "SENTRY_AUTH_TOKEN=<token> sentry --log-level debug release list",
      ]);
    });

    test("--allow-failure becomes `|| true`", () => {
      expect(
        equivalent(["--allow-failure", "sourcemaps", "upload", "./dist"]),
      ).toEqual({
        commands: ["sentry sourcemap upload ./dist || true"],
        notes: ["v4 has no --allow-failure; `|| true` ignores a failure."],
      });
    });

    test("command flags before the command are translated too", () => {
      expect(
        equivalent(["-o", "acme", "-p", "web", "releases", "new", "1.0.0"]),
      ).toEqual({
        commands: ["sentry release create acme/1.0.0 -p web"],
        notes: ["v4 reads command flags only after the command."],
      });
      expect(
        equivalent(["-o", "acme", "debug-files", "upload", "./b"])?.commands,
      ).toEqual(["sentry debug-files upload ./b --org acme"]);
    });

    test("a route name as a flag value is not the command", () => {
      expect(
        equivalent(["-p", "project", "releases", "new", "1.0.0"])?.commands,
      ).toEqual(["sentry release create 1.0.0 -p project"]);
    });

    test("a plural alias without a subcommand names the list command", () => {
      expect(equivalent(["projects", "-o", "acme"])?.commands).toEqual([
        "sentry project list --org acme",
      ]);
    });

    test("debug-files upload -o/-p become --org/--project", () => {
      expect(
        equivalent(["debug-files", "upload", "-o", "acme", "-p", "ios", "./b"])
          ?.commands,
      ).toEqual(["sentry debug-files upload ./b --org acme --project ios"]);
    });
  });

  describe("dropped flags", () => {
    test("sourcemaps upload --validate points at sourcemap resolve", () => {
      expect(
        equivalent(["sourcemaps", "upload", "--validate", "./dist"]),
      ).toEqual({
        commands: ["sentry sourcemap upload ./dist"],
        notes: [
          "--validate is not in v4. To check how each file's sourcemap resolves, run: sentry sourcemap resolve ./dist",
        ].map((n) => n.replace("sentry", getInvocationCommand())),
      });
    });

    test("sourcemaps upload renames v3 short flags and --wait-for", () => {
      expect(
        equivalent([
          "sourcemaps",
          "upload",
          "-u",
          "~/",
          "-x",
          ".js",
          "--wait-for",
          "600",
          "./dist",
        ])?.commands,
      ).toEqual([
        "sentry sourcemap upload ./dist --url-prefix '~/' --ext .js --wait=600",
      ]);
    });

    test("release set-commits --ignore-missing is the v4 default", () => {
      expect(
        equivalent(["release", "set-commits", "1.0.0", "--ignore-missing"]),
      ).toEqual({
        commands: ["sentry release set-commits 1.0.0"],
        notes: [
          "--ignore-missing is the default in v4: when the previous release's commit is not in the local history, set-commits reads the last --initial-depth commits instead.",
        ],
      });
    });
  });

  describe("v4 syntax", () => {
    test.each([
      [["release", "create", "1.0.0", "--bogus"]],
      [["release", "list", "--bogus"]],
      [["release", "deploys", "1.0.0", "--bogus"]],
      [["releases", "--bogus"]],
      [["sourcemap", "upload", "./dist", "--bogus"]],
      [["issue", "list", "--bogus"]],
      [["projects", "my-project", "--bogus"]],
    ])("%j has no v3 equivalent", (args) => {
      expect(equivalent(args)).toBeUndefined();
    });

    test("a plural alias with extra positionals names the singular route", () => {
      expect(equivalent(["projects", "view", "cli"], true)?.commands).toEqual([
        "sentry project view cli",
      ]);
    });
  });
});

describe("argument errors for v3 syntax", () => {
  const getConfigDir = useTestConfigDir("v3-equivalents-");
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;

  afterEach(() => {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
  });

  /** Run the CLI; return stdout, stderr, and the exit code. */
  async function runCli(
    args: string[],
  ): Promise<{ stdout: string; stderr: string; exitCode: unknown }> {
    let stdout = "";
    let stderr = "";
    process.exitCode = undefined;
    // The hint reads the arguments the way the CLI got them
    process.argv = ["node", "sentry", ...args];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
    const env = { ...process.env, SENTRY_AUTH_TOKEN: "sntrys_test" };
    await run(app, args, {
      process,
      env,
      cwd: getConfigDir(),
      homeDir: homedir(),
      configDir: getConfigDir(),
      stdout: { write: (data: string) => (stdout += data) },
      stderr: process.stderr,
      stdin: process.stdin,
    });
    return { stdout, stderr, exitCode: process.exitCode };
  }

  test.each([
    [["releases", "new", "1.0.0"], "release create 1.0.0"],
    [
      ["releases", "files", "1.0.0", "upload-sourcemaps", "./dist"],
      "sourcemap upload ./dist --release 1.0.0",
    ],
    [["releases", "-o", "acme", "-p", "web"], "release list acme/web"],
    [
      ["--auth-token", "sntrys_secret", "releases", "list"],
      "SENTRY_AUTH_TOKEN=<token>",
    ],
    [
      ["debug-files", "upload", "--auth-token", "sntrys_secret", "./build"],
      "debug-files upload ./build",
    ],
    [
      ["sourcemaps", "upload", "--validate", "./dist"],
      "sourcemap resolve ./dist",
    ],
    [
      ["release", "set-commits", "1.0.0", "--ignore-missing"],
      "--ignore-missing is the default in v4",
    ],
  ])("%j still fails with 252 and names %s", async (args, expected) => {
    const { stdout, stderr, exitCode } = await runCli(args);
    expect(exitCode).toBe(ExitCode.InvalidArgument);
    expect(stdout).toBe("");
    expect(stderr).toContain(expected);
    expect(stderr).not.toContain("sntrys_secret");
  });

  test("`releases propose-version` still fails with 21 and names the v4 command", async () => {
    const { stdout, stderr, exitCode } = await runCli([
      "releases",
      "propose-version",
    ]);
    expect(exitCode).toBe(EXIT.VALIDATION);
    expect(stdout).toBe("");
    expect(stderr).toContain("release propose-version");
  });

  test("`releases new` without a version names `release create`", async () => {
    const { stderr, exitCode } = await runCli(["releases", "new"]);
    expect(exitCode).toBe(EXIT.VALIDATION);
    expect(stderr).toContain("Run: ");
    expect(stderr).toContain("release create");
  });
});
