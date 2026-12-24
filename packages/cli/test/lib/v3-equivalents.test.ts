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
import { runWithV4Equivalent } from "../../src/lib/application.js";
import { DEFAULT_SENTRY_URL } from "../../src/lib/constants.js";
import { getEnv } from "../../src/lib/env.js";
import { getEnvTokenHost } from "../../src/lib/env-token-host.js";
import { EXIT } from "../../src/lib/errors.js";
import {
  findV4Equivalent,
  type V4Equivalent,
} from "../../src/lib/v3-equivalents.js";
import { useTestConfigDir } from "../helpers.js";

/** `findV4Equivalent` as the argument error calls it. */
function find(args: string[], extraPositional = false) {
  return findV4Equivalent(args, {
    pluralAliases: PLURAL_TO_SINGULAR,
    extraPositional,
  });
}

/** What {@link find} prints, with `sentry` as the program. */
function equivalent(
  args: string[],
  extraPositional = false,
): Pick<V4Equivalent, "commands" | "notes"> | undefined {
  const found = find(args, extraPositional);
  // The program is `npx -y sentry` when the tests run through npx
  const program = getInvocationCommand();
  return (
    found && {
      commands: found.commands.map((c) => c.replace(program, "sentry")),
      notes: found.notes,
    }
  );
}

describe("findV4Equivalent", () => {
  describe("releases <subcommand>", () => {
    const PLURAL = "v4 renamed releases to release.";
    const FILES_RENAMED =
      "v4 renamed release files upload-sourcemaps to sourcemap upload.";
    test.each([
      [
        ["releases", "new", "1.0.0"],
        "sentry release create 1.0.0",
        [PLURAL, "v4 renamed release new to release create."],
      ],
      [
        ["releases", "finalize", "1.0.0"],
        "sentry release finalize 1.0.0",
        [PLURAL],
      ],
      [
        ["releases", "set-commits", "1.0.0", "--auto"],
        "sentry release set-commits 1.0.0 --auto",
        [PLURAL],
      ],
      [
        ["releases", "set-commits", "1.0.0", "-c", "acme/web@abc123"],
        "sentry release set-commits 1.0.0 --commit acme/web@abc123",
        [PLURAL, "v4 spells -c as --commit."],
      ],
      [
        ["releases", "info", "1.0.0"],
        "sentry release view 1.0.0",
        [PLURAL, "v4 renamed release info to release view."],
      ],
      [
        ["releases", "new", "1.0.0", "--finalize", "--url", "https://x.test/1"],
        "sentry release create 1.0.0 --finalize --url https://x.test/1",
        [PLURAL, "v4 renamed release new to release create."],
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
        [PLURAL, "v4 renamed release deploys new to release deploy."],
      ],
      [
        ["releases", "deploys", "1.0.0", "new", "-u", "https://ci.test/42"],
        "sentry release deploy 1.0.0 <environment> --url https://ci.test/42",
        [
          PLURAL,
          "v4 renamed release deploys new to release deploy.",
          "v4 spells -u as --url.",
        ],
      ],
      [
        ["releases", "deploys", "1.0.0", "list"],
        "sentry release deploys 1.0.0",
        [PLURAL],
      ],
      [
        ["releases", "deploys", "list", "1.0.0"],
        "sentry release deploys 1.0.0",
        [PLURAL],
      ],
    ])("%j → %s", (args, command, notes) => {
      expect(equivalent(args, true)).toEqual({ commands: [command], notes });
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
        notes: [
          PLURAL,
          FILES_RENAMED,
          "--rewrite is the default in v4; dropped.",
        ],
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
        notes: [PLURAL, FILES_RENAMED, "v4 uploads one directory per run."],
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
        expect(found?.notes).toHaveLength(2);
        expect(found?.notes[1]).toContain(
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
    const PLURAL = "v4 renamed releases to release.";
    const LIST_TARGET =
      "v4 takes the org and project as <org>/<project>, not as flags.";
    const ORG_VERSION = "v4 takes the org as <org>/<version>, not as a flag.";
    test.each([
      [["releases", "-p", "web"], "sentry release list web", [LIST_TARGET]],
      [["releases", "-o", "acme"], "sentry release list acme/", [LIST_TARGET]],
      [
        ["releases", "-o", "acme", "-p", "web"],
        "sentry release list acme/web",
        [LIST_TARGET],
      ],
      [
        ["releases", "-o", "acme", "-p", "web", "new", "1.0.0"],
        "sentry release create acme/1.0.0 -p web",
        ["v4 renamed release new to release create.", ORG_VERSION],
      ],
      [
        ["releases", "--org", "acme", "--project", "web", "finalize", "1.0.0"],
        "sentry release finalize acme/1.0.0",
        [ORG_VERSION],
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
        [ORG_VERSION, "v4 renamed release deploys new to release deploy."],
      ],
    ])("%j → %s", (args, command, notes) => {
      expect(equivalent(args)).toEqual({
        commands: [command],
        notes: [PLURAL, ...notes],
      });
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
        notes: [
          "v4 reads the Sentry URL from SENTRY_URL, not --url.",
          "v4 renamed releases to release.",
          "v4 renamed release new to release create.",
        ],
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
        notes: [
          "v4 reads command flags only after the command.",
          "v4 renamed sourcemaps to sourcemap.",
        ],
      });
      expect(equivalent(["-c", "next", "issues", "list"])).toEqual({
        commands: ["sentry issue list -c next"],
        notes: [
          "v4 reads command flags only after the command.",
          "v4 renamed issues to issue.",
        ],
      });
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
        notes: [
          "v4 has no --allow-failure; `|| true` ignores a failure.",
          "v4 renamed sourcemaps to sourcemap.",
        ],
      });
    });

    test("command flags before the command are translated too", () => {
      expect(
        equivalent(["-o", "acme", "-p", "web", "releases", "new", "1.0.0"]),
      ).toEqual({
        commands: ["sentry release create acme/1.0.0 -p web"],
        notes: [
          "v4 reads command flags only after the command.",
          "v4 renamed releases to release.",
          "v4 renamed release new to release create.",
          "v4 takes the org as <org>/<version>, not as a flag.",
        ],
      });
      expect(
        equivalent(["-o", "acme", "debug-files", "upload", "./b"])?.commands,
      ).toEqual(["SENTRY_ORG=acme sentry debug-files upload ./b"]);
    });

    test("a route name as a flag value is not the command", () => {
      expect(
        equivalent(["-p", "project", "releases", "new", "1.0.0"])?.commands,
      ).toEqual(["sentry release create 1.0.0 -p project"]);
    });

    test("a plural alias without a subcommand names the list command", () => {
      expect(equivalent(["projects", "-o", "acme"])).toEqual({
        commands: ["SENTRY_ORG=acme sentry project list"],
        notes: [
          "v4 renamed projects to project list.",
          "v4 reads the org from SENTRY_ORG, not -o.",
        ],
      });
    });

    test("debug-files upload -o/-p become the <org>/<project> first argument", () => {
      const found = find([
        "debug-files",
        "upload",
        "-o",
        "acme",
        "-p",
        "ios",
        "./b",
      ]);
      expect(found?.run).toEqual({
        argvs: [["debug-files", "upload", "acme/ios", "./b"]],
        env: {},
        allowFailure: false,
      });
      expect(
        equivalent(["debug-files", "upload", "-o", "acme", "-p", "ios", "./b"]),
      ).toEqual({
        commands: ["sentry debug-files upload acme/ios ./b"],
        notes: [
          "v4 takes the org and project as an <org>/<project> first argument, not as -o and -p.",
        ],
      });
    });

    test("debug-files upload -p alone becomes the <project> first argument", () => {
      expect(
        equivalent([
          "debug-files",
          "upload",
          "--include-sources",
          "-p",
          "ios",
          "./b",
        ]),
      ).toEqual({
        commands: ["sentry debug-files upload ios --include-sources ./b"],
        notes: [
          "v4 takes the project as a <project> first argument, not as -p.",
        ],
      });
    });

    test("debug-files upload -o alone stays SENTRY_ORG", () => {
      expect(find(["debug-files", "upload", "-o", "acme", "./b"])?.run).toEqual(
        {
          argvs: [["debug-files", "upload", "./b"]],
          env: { SENTRY_ORG: "acme" },
          allowFailure: false,
        },
      );
    });

    test.each([
      [
        [
          "debug-files",
          "proguard",
          "upload",
          "-o",
          "acme",
          "-p",
          "app",
          "mapping.txt",
        ],
        "sentry debug-files proguard upload acme/app mapping.txt",
      ],
      [
        [
          "dart-symbol-map",
          "upload",
          "-o",
          "acme",
          "-p",
          "app",
          "--debug-id",
          "x",
          "map.json",
        ],
        "sentry dart-symbol-map upload acme/app --debug-id x map.json",
      ],
      [
        ["build", "upload", "-o", "acme", "-p", "app", "app.apk"],
        "sentry build upload acme/app app.apk",
      ],
      [
        ["snapshots", "upload", "-o", "acme", "-p", "app", "./shots"],
        "sentry snapshot upload acme/app ./shots",
      ],
      [
        ["code-mappings", "upload", "-o", "acme", "-p", "app", "map.json"],
        "sentry code-mappings upload acme/app map.json",
      ],
    ])("%j runs %s", (args, command) => {
      expect(equivalent(args)?.commands).toEqual([command]);
    });

    test("sourcemaps upload -o -p puts the target before each directory", () => {
      expect(
        equivalent([
          "sourcemaps",
          "upload",
          "-o",
          "acme",
          "-p",
          "web",
          "./a",
          "./b",
        ]),
      ).toEqual({
        commands: [
          "sentry sourcemap upload acme/web ./a",
          "sentry sourcemap upload acme/web ./b",
        ],
        notes: [
          "v4 renamed sourcemaps to sourcemap.",
          "v4 takes the org and project as an <org>/<project> first argument, not as -o and -p.",
          "v4 uploads one directory per run.",
        ],
      });
    });

    test("releases files upload-sourcemaps -p puts the target first", () => {
      expect(
        equivalent(
          [
            "releases",
            "files",
            "1.0.0",
            "upload-sourcemaps",
            "-p",
            "web",
            "./dist",
          ],
          true,
        )?.commands,
      ).toEqual(["sentry sourcemap upload web ./dist --release 1.0.0"]);
    });
  });

  describe("dropped flags", () => {
    test("sourcemaps upload --validate points at sourcemap resolve", () => {
      expect(
        equivalent(["sourcemaps", "upload", "--validate", "./dist"]),
      ).toEqual({
        commands: ["sentry sourcemap upload ./dist"],
        notes: [
          "v4 renamed sourcemaps to sourcemap.",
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
        ]),
      ).toEqual({
        commands: [
          "sentry sourcemap upload ./dist --url-prefix '~/' --ext .js --wait=600",
        ],
        notes: [
          "v4 renamed sourcemaps to sourcemap.",
          "v4 spells -u as --url-prefix, -x as --ext and --wait-for as --wait=<value>.",
        ],
      });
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

  describe("the command to run", () => {
    test("is the v4 argv, with v3 flags that became variables in env", () => {
      expect(
        find([
          "--auth-token",
          "sntrys_secret",
          "releases",
          "-o",
          "acme",
          "new",
          "1.0.0",
        ])?.run,
      ).toEqual({
        argvs: [["release", "create", "acme/1.0.0"]],
        // v3's --auth-token beat a stored login
        env: {
          SENTRY_AUTH_TOKEN: "sntrys_secret",
          SENTRY_FORCE_ENV_TOKEN: "1",
        },
        allowFailure: false,
      });
    });

    test("keeps a --url the v4 command has itself", () => {
      expect(
        find([
          "--auth-token",
          "x",
          "auth",
          "login",
          "--url",
          "https://sentry.example.com",
        ])?.run,
      ).toMatchObject({
        argvs: [["auth", "login", "--url", "https://sentry.example.com"]],
        env: { SENTRY_AUTH_TOKEN: "x" },
      });
    });

    test("drops set-commits --ignore-empty, which v4 does not have", () => {
      expect(
        find(["releases", "set-commits", "1.0.0", "--auto", "--ignore-empty"])
          ?.run?.argvs,
      ).toEqual([["release", "set-commits", "1.0.0", "--auto"]]);
    });

    test("keeps deploys new --started/--finished, which release deploy parses (CLI-252)", () => {
      expect(
        find([
          "releases",
          "deploys",
          "1.0.0",
          "new",
          "-e",
          "production",
          "--started",
          "1700000000",
          "--finished",
          "1700000060",
        ])?.run?.argvs,
      ).toEqual([
        [
          "release",
          "deploy",
          "1.0.0",
          "production",
          "--started",
          "1700000000",
          "--finished",
          "1700000060",
        ],
      ]);
    });

    test("reads a subcommand after a plural alias when a flag failed first", () => {
      expect(
        find(["projects", "--auth-token", "x", "view", "cli"])?.run?.argvs,
      ).toEqual([["project", "view", "cli"]]);
    });

    test.each([
      // A placeholder for what v3 defaulted
      // No environment or version: v3 required them too
      [["releases", "deploys", "1.0.0", "new"]],
      [["releases", "new"]],
      // No v4 command
      [["releases", "files", "1.0.0", "list"]],
    ])("is unset for %j", (args) => {
      expect(find(args, true)?.run).toBeUndefined();
    });
  });

  describe("moved top-level commands", () => {
    test.each([
      [["login"], "sentry auth login"],
      [["logout"], "sentry auth logout"],
      [["update"], "sentry cli upgrade"],
      [["uninstall"], "sentry cli uninstall"],
      [["upload-dif", "./out"], "sentry debug-file upload ./out"],
      [["upload-dsym", "./out"], "sentry debug-file upload ./out"],
      [
        ["upload-proguard", "mapping.txt"],
        "sentry debug-file proguard upload mapping.txt",
      ],
      [["difutil", "check", "a.dSYM"], "sentry debug-file check a.dSYM"],
      [
        ["--auth-token", "T", "upload-dif", "-o", "acme", "-p", "web", "./out"],
        "SENTRY_AUTH_TOKEN=<token> sentry debug-file upload acme/web ./out",
      ],
      [
        ["upload-dsym", "-o", "acme", "-p", "ios", "--wait-for", "60", "./out"],
        "sentry debug-file upload acme/ios ./out --wait=60",
      ],
      [
        ["upload-proguard", "-o", "acme", "-p", "app", "mapping.txt"],
        "sentry debug-file proguard upload acme/app mapping.txt",
      ],
    ])("%j runs %s", (args, command) => {
      expect(equivalent(args)?.commands).toEqual([command]);
      expect(find(args)?.moved).toBe(true);
    });

    test.each([
      [["-V", "--verbose", "upload-dif", "./out"]],
      [["--verbose", "-V", "upload-dif", "./out"]],
      [["-V", "upload-dif", "./out"]],
      [["-V", "releases", "new", "1.0.0"]],
    ])("%j has no equivalent: -V prints the version", (args) => {
      expect(find(args)).toBeUndefined();
    });

    test("difutil without a debug-files subcommand has no equivalent", () => {
      expect(find(["difutil", "id", "a.dSYM"])).toBeUndefined();
    });

    test("a v4 route is not moved", () => {
      expect(find(["send-event", "-m", "hi"])?.moved).not.toBe(true);
    });
  });

  describe("v3 deploys", () => {
    test.each([
      [
        ["deploys", "new", "--release", "1.0.0", "-e", "production"],
        "sentry release deploy 1.0.0 production",
      ],
      [
        ["deploys", "new", "-r", "1.0.0", "-e", "dev", "--name", "run-1"],
        "sentry release deploy 1.0.0 dev run-1",
      ],
      [
        [
          "--url",
          "https://sentry.example.com",
          "deploys",
          "new",
          "--release",
          "1.0.0",
          "--env",
          "staging",
        ],
        "SENTRY_URL=https://sentry.example.com sentry release deploy 1.0.0 staging",
      ],
      [
        ["deploys", "new", "-p", "web", "--release", "1.0.0", "-e", "prod"],
        "sentry release deploy 1.0.0 prod",
      ],
      [
        ["deploys", "list", "--release", "1.0.0"],
        "sentry release deploys 1.0.0",
      ],
    ])("%j runs %s", (args, command) => {
      expect(equivalent(args)?.commands).toEqual([command]);
      const found = find(args);
      expect(found?.moved).toBe(true);
      expect(found?.run).toBeDefined();
    });

    test("releases deploys new takes --release as the version", () => {
      expect(
        equivalent(
          [
            "releases",
            "deploys",
            "new",
            "-e",
            "integration",
            "--release",
            "1.0.0",
          ],
          true,
        )?.commands,
      ).toEqual(["sentry release deploy 1.0.0 integration"]);
    });

    test("the release defaults to SENTRY_RELEASE, as in v3", () => {
      vi.stubEnv("SENTRY_RELEASE", "2.0.0");
      try {
        expect(find(["deploys", "new", "-e", "prod"])?.run?.argvs).toEqual([
          ["release", "deploy", "2.0.0", "prod"],
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test("without a release or SENTRY_RELEASE, it names the v4 command", () => {
      vi.stubEnv("SENTRY_RELEASE", "");
      try {
        const found = find(["deploys", "new", "-e", "prod"]);
        expect(found?.run).toBeUndefined();
        expect(equivalent(["deploys", "new", "-e", "prod"])?.commands).toEqual([
          "sentry release deploy <version> prod",
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  describe("sourcemaps inject", () => {
    test.each([
      [
        ["sourcemaps", "inject", "./build", "--release", "1.0.0"],
        ["sentry sourcemap inject ./build"],
      ],
      [
        [
          "sourcemaps",
          "inject",
          "-o",
          "acme",
          "-p",
          "web",
          "-r",
          "1.0",
          "./build",
        ],
        ["sentry sourcemap inject ./build"],
      ],
      [
        ["sourcemaps", "inject", "./build", "-i", "node_modules"],
        ["sentry sourcemap inject ./build --ignore node_modules"],
      ],
      [
        ["sourcemaps", "inject", "./a", "./b"],
        ["sentry sourcemap inject ./a", "sentry sourcemap inject ./b"],
      ],
    ])("%j runs %j", (args, commands) => {
      expect(equivalent(args)?.commands).toEqual(commands);
      expect(find(args)?.run).toBeDefined();
    });

    test("says where the dropped release goes", () => {
      expect(
        equivalent(["sourcemaps", "inject", "./build", "--release", "1.0.0"])
          ?.notes,
      ).toEqual([
        "v4 renamed sourcemaps to sourcemap.",
        "sourcemap inject reads no org, project or release; dropped. Pass them to sourcemap upload.",
      ]);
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
    vi.unstubAllEnvs();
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
    [["projects", "view", "cli"], "project view cli"],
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
  ])(
    "%j fails with 252 under Stricli's run and names %s",
    async (args, expected) => {
      const { stdout, stderr, exitCode } = await runCli(args);
      expect(exitCode).toBe(ExitCode.InvalidArgument);
      expect(stdout).toBe("");
      expect(stderr).toContain(expected);
      expect(stderr).not.toContain("sntrys_secret");
    },
  );

  test("`releases propose-version` still fails with 21 and names the v4 command", async () => {
    const { stdout, stderr, exitCode } = await runCli([
      "releases",
      "propose-version",
    ]);
    expect(exitCode).toBe(EXIT.VALIDATION);
    expect(stdout).toBe("");
    expect(stderr).toContain("release propose-version");
  });

  test.each([
    [["releases", "new"], "release create"],
    [["releases", "new", "1.0.0"], "release create"],
    [["releases", "list", "my-org/"], "release list"],
    [["attributes", "list", "my-org/"], "attribute list"],
  ])("%j fails with 21 and names %s", async (args, expected) => {
    const { stdout, stderr, exitCode } = await runCli(args);
    expect(exitCode).toBe(EXIT.VALIDATION);
    expect(stdout).toBe("");
    expect(stderr).toContain("Run: ");
    expect(stderr).toContain(expected);
  });

  /**
   * Run `args` the way the CLI runner does. The v4 command is recorded with
   * its environment and exits 1, rather than calling Sentry.
   */
  async function runAsCli(args: string[], rerunError?: Error) {
    let stderr = "";
    process.exitCode = undefined;
    process.argv = ["node", "sentry", ...args];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
    const reruns: {
      argv: string[];
      env: NodeJS.ProcessEnv;
      tokenHost: string;
    }[] = [];
    const ran = await runWithV4Equivalent(args, {
      run: (argv) =>
        run(app, argv, {
          process,
          env: process.env,
          cwd: getConfigDir(),
          homeDir: homedir(),
          configDir: getConfigDir(),
          stdout: { write: () => true },
          stderr: process.stderr,
          stdin: process.stdin,
        }),
      runV4: async (argv) => {
        reruns.push({ argv, env: getEnv(), tokenHost: getEnvTokenHost() });
        process.exitCode = 1;
        if (rerunError) {
          throw rerunError;
        }
      },
    });
    return { ran, reruns, stderr, exitCode: process.exitCode };
  }

  test("the CLI runs the v4 command instead, with a warning", async () => {
    const { ran, reruns, stderr, exitCode } = await runAsCli([
      "releases",
      "new",
      "1.0.0",
    ]);
    expect(ran).toBe(true);
    expect(reruns.map((r) => r.argv)).toEqual([["release", "create", "1.0.0"]]);
    expect(stderr).toContain("sentry-cli v3 syntax");
    expect(stderr).toContain("Running: ");
    expect(stderr).toContain("release create 1.0.0");
    expect(stderr).not.toContain("No flag registered");
    // The v4 command's exit code, not 252
    expect(exitCode).toBe(1);
  });

  test("`releases info` runs `release view`, not a search in a project `info`", async () => {
    const { ran, reruns } = await runAsCli(["releases", "info", "1.0.0"]);
    expect(ran).toBe(true);
    expect(reruns.map((r) => r.argv)).toEqual([["release", "view", "1.0.0"]]);
  });

  test("`releases propose-version` runs `release propose-version` (CLI-5VS)", async () => {
    const { ran, reruns, stderr } = await runAsCli([
      "releases",
      "propose-version",
    ]);
    expect(ran).toBe(true);
    expect(reruns.map((r) => r.argv)).toEqual([["release", "propose-version"]]);
    expect(stderr).toContain("sentry-cli v3 syntax");
    expect(stderr).not.toContain("the plural alias only lists");
  });

  test("`snapshots upload` runs `snapshot upload` now that `snapshots` lists", async () => {
    const { ran, reruns } = await runAsCli([
      "snapshots",
      "upload",
      "my-org/mobile",
      "./snapshots",
    ]);
    expect(ran).toBe(true);
    expect(reruns.map((r) => r.argv)).toEqual([
      ["snapshot", "upload", "my-org/mobile", "./snapshots"],
    ]);
  });

  test("`releases new` without a version still names `release create`", async () => {
    const { ran, reruns, stderr, exitCode } = await runAsCli([
      "releases",
      "new",
    ]);
    expect(ran).toBe(false);
    expect(reruns).toEqual([]);
    expect(exitCode).toBe(EXIT.VALIDATION);
    expect(stderr).toContain("release create");
  });

  test("v3 `deploys new --release` runs `release deploy`", async () => {
    const { ran, reruns, stderr } = await runAsCli([
      "deploys",
      "new",
      "--release",
      "1.0.0",
      "-e",
      "production",
    ]);
    expect(ran).toBe(true);
    expect(reruns.map((r) => r.argv)).toEqual([
      ["release", "deploy", "1.0.0", "production"],
    ]);
    expect(stderr).toContain("sentry-cli v3 syntax");
  });

  test("`sourcemaps inject --release` runs `sourcemap inject`", async () => {
    const { ran, reruns } = await runAsCli([
      "sourcemaps",
      "inject",
      "./build",
      "--release",
      "1.0.0",
    ]);
    expect(ran).toBe(true);
    expect(reruns.map((r) => r.argv)).toEqual([
      ["sourcemap", "inject", "./build"],
    ]);
  });

  test("a moved v3 command runs its v4 command, with a warning", async () => {
    const { ran, reruns, stderr, exitCode } = await runAsCli([
      "upload-dif",
      "--include-sources",
      "./out",
    ]);
    expect(ran).toBe(true);
    expect(reruns.map((r) => r.argv)).toEqual([
      ["debug-file", "upload", "--include-sources", "./out"],
    ]);
    expect(stderr).toContain("sentry-cli v3 syntax");
    expect(stderr).toContain("debug-file upload --include-sources ./out");
    expect(stderr).not.toContain("Command not found");
    expect(exitCode).toBe(1);
  });

  test("v3 flags that became variables run with the variables set", async () => {
    const { reruns, stderr } = await runAsCli([
      "--auth-token",
      "sntrys_secret",
      "--url",
      "https://sentry.example.com",
      "releases",
      "-p",
      "web",
    ]);
    expect(reruns.map((r) => r.argv)).toEqual([["release", "list", "web"]]);
    expect(reruns[0]?.env["SENTRY_AUTH_TOKEN"]).toBe("sntrys_secret");
    expect(reruns[0]?.env["SENTRY_URL"]).toBe("https://sentry.example.com");
    expect(stderr).not.toContain("sntrys_secret");
  });

  test("a v3 --url does not re-scope a token from the environment", async () => {
    vi.stubEnv("SENTRY_AUTH_TOKEN", "opaque-env-token");
    vi.stubEnv("SENTRY_HOST", "");
    vi.stubEnv("SENTRY_URL", "");
    const { reruns } = await runAsCli([
      "--url",
      "https://sentry.example.com",
      "releases",
      "list",
    ]);
    expect(reruns[0]?.env["SENTRY_URL"]).toBe("https://sentry.example.com");
    expect(reruns[0]?.tokenHost).toBe(DEFAULT_SENTRY_URL);
  });

  test("a v3 --auth-token and --url scope that token to that URL", async () => {
    const { reruns } = await runAsCli([
      "--auth-token",
      "opaque-argv-token",
      "--url",
      "https://sentry.example.com",
      "releases",
      "list",
    ]);
    expect(reruns[0]?.env["SENTRY_HOST"]).toBe("https://sentry.example.com");
    expect(reruns[0]?.tokenHost).toBe("https://sentry.example.com");
  });

  test("--allow-failure exits 0 whatever the v4 command does", async () => {
    const { reruns, exitCode } = await runAsCli([
      "--allow-failure",
      "releases",
      "new",
      "1.0.0",
    ]);
    expect(reruns).toHaveLength(1);
    expect(exitCode).toBe(0);
  });

  test("--allow-failure exits 0 when the v4 command throws", async () => {
    const { stderr, exitCode } = await runAsCli(
      ["--allow-failure", "releases", "new", "1.0.0"],
      new Error("not authenticated"),
    );
    expect(exitCode).toBe(0);
    expect(stderr).toContain("not authenticated");
  });

  test("one v4 run per directory, stopping at the first failure", async () => {
    const { reruns, stderr, exitCode } = await runAsCli([
      "sourcemaps",
      "upload",
      "./a",
      "./b",
    ]);
    // The recorded v4 command exits 1, so ./b never runs
    expect(reruns.map((r) => r.argv)).toEqual([["sourcemap", "upload", "./a"]]);
    expect(stderr).toContain("sourcemap upload ./b");
    expect(exitCode).toBe(1);
  });

  test("a v4 command that throws without --allow-failure rethrows", async () => {
    await expect(
      runAsCli(["releases", "new", "1.0.0"], new Error("not authenticated")),
    ).rejects.toThrow("not authenticated");
  });

  test.each([
    // No environment: v3 required one too
    [["releases", "deploys", "1.0.0", "new"]],
    // No v4 command
    [["releases", "files", "1.0.0", "list"]],
  ])("%j still fails with 252 and names the v4 command", async (args) => {
    const { ran, reruns, stderr, exitCode } = await runAsCli(args);
    expect(ran).toBe(false);
    expect(reruns).toEqual([]);
    expect(exitCode).toBe(ExitCode.InvalidArgument);
    expect(stderr).toMatch(/Did you mean|v4 has no/);
  });
});
