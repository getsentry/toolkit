/**
 * Tests for `sentry wizard`: its command line (`[<org>/<project>]
 * [<integration>]`, `--force`, the Apple Snapshots target flags, and the
 * flags that answer questions), what it passes to a wizard flow, and how a
 * stopped wizard sets the exit code.
 */

import { buildApplication, run } from "@stricli/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const { runNextjsWizard, runAppleSnapshotsWizard, isTelemetryEnabled } =
  vi.hoisted(() => ({
    runNextjsWizard: vi.fn<(options: unknown) => Promise<void>>(),
    runAppleSnapshotsWizard: vi.fn<(options: unknown) => Promise<void>>(),
    isTelemetryEnabled: vi.fn<() => boolean>(),
  }));
vi.mock("../../src/lib/wizard/nextjs/nextjs-wizard.js", () => ({
  runNextjsWizard,
}));
vi.mock(
  "../../src/lib/wizard/apple/snapshots/apple-snapshots-wizard.js",
  () => ({ runAppleSnapshotsWizard }),
);
vi.mock("../../src/lib/telemetry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/telemetry.js")>()),
  isTelemetryEnabled,
}));

const { runRemixWizard, runReactRouterWizard, runSvelteKitWizard } = vi.hoisted(
  () => ({
    runRemixWizard: vi.fn<(options: unknown) => Promise<void>>(),
    runReactRouterWizard: vi.fn<(options: unknown) => Promise<void>>(),
    runSvelteKitWizard: vi.fn<(options: unknown) => Promise<void>>(),
  }),
);
vi.mock("../../src/lib/wizard/remix/remix-wizard.js", () => ({
  runRemixWizard,
}));
vi.mock("../../src/lib/wizard/react-router/react-router-wizard.js", () => ({
  runReactRouterWizard,
}));
vi.mock("../../src/lib/wizard/sveltekit/sveltekit-wizard.js", () => ({
  runSvelteKitWizard,
}));

import {
  parseWizardArguments,
  wizardCommand,
} from "../../src/commands/wizard.js";
import type { SentryContext } from "../../src/context.js";
import { buildCommand } from "../../src/lib/command.js";
import { ValidationError, WizardExitError } from "../../src/lib/errors.js";
import {
  hasWizardRunner,
  INTEGRATION_IDS,
  runWizard,
} from "../../src/lib/wizard/run.js";
import {
  answerOrAsk,
  WIZARD_ANSWER_FLAG_NAMES,
  type WizardAnswerFlag,
} from "../../src/lib/wizard/utils/answers.js";
import type { WizardOptions } from "../../src/lib/wizard/utils/types.js";
import type { Writer } from "../../src/types/index.js";
import { loadCommand, useTestConfigDir } from "../helpers.js";

useTestConfigDir("wizard-test-");

async function runWizardCommand(
  flags: Record<string, unknown> = {},
  ...args: string[]
): Promise<void> {
  const context = {
    process,
    env: process.env,
    stdout: { write: vi.fn<Writer["write"]>(() => true) },
    stderr: { write: vi.fn<Writer["write"]>(() => true) },
    stdin: process.stdin,
    cwd: "/tmp",
    homeDir: "/tmp",
    configDir: "/tmp",
  } as unknown as SentryContext;
  const func = await loadCommand(wizardCommand);
  await func.call(context, { force: false, ...flags }, ...args);
}

/** The options the Next.js flow was called with. */
function nextjsOptions(): Record<string, unknown> {
  expect(runNextjsWizard).toHaveBeenCalledTimes(1);
  return runNextjsWizard.mock.calls[0]?.[0] as Record<string, unknown>;
}

beforeEach(() => {
  runNextjsWizard.mockReset();
  runNextjsWizard.mockResolvedValue(undefined);
  isTelemetryEnabled.mockReset();
  isTelemetryEnabled.mockReturnValue(true);
  vi.stubEnv("SENTRY_SPOTLIGHT", "");
  process.exitCode = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

describe("sentry wizard flags", () => {
  /** Flags and aliases `buildCommand` adds to every command. */
  const injected = buildCommand({
    exposure: "exposed",
    auth: false,
    docs: { brief: "probe" },
    parameters: {},
    // oxlint-disable-next-line require-yield -- A probe; it never runs.
    async *func() {
      await Promise.resolve();
    },
  }).parameters;

  test("the wizard's flags are --force (-f), the Apple Snapshots targets, and the answer flags, none hidden", () => {
    const { flags = {}, aliases = {} } = wizardCommand.parameters as {
      flags?: Record<string, { hidden?: boolean }>;
      aliases?: Record<string, string>;
    };
    const ownFlags = Object.keys(flags).filter(
      (name) => !(name in (injected.flags ?? {})),
    );
    const ownAliases = Object.entries(aliases).filter(
      ([alias]) => !(alias in (injected.aliases ?? {})),
    );

    expect(ownFlags).toEqual([
      "force",
      "app-target",
      "hosted-test-target",
      ...WIZARD_ANSWER_FLAG_NAMES,
    ]);
    for (const name of ownFlags) {
      expect(flags[name]?.hidden).toBeUndefined();
    }
    expect(Object.fromEntries(ownAliases)).toEqual({ f: "force" });
  });
});

describe("parseWizardArguments", () => {
  test("no arguments: the user picks the integration and the project", () => {
    expect(parseWizardArguments([])).toEqual({
      target: { type: "auto-detect" },
    });
  });

  test("an integration alone", () => {
    expect(parseWizardArguments(["nextjs"])).toEqual({
      target: { type: "auto-detect" },
      integration: "nextjs",
    });
  });

  test("a target alone", () => {
    expect(parseWizardArguments(["my-org/my-project"])).toEqual({
      target: { type: "explicit", org: "my-org", project: "my-project" },
    });
    expect(parseWizardArguments(["my-org/"])).toEqual({
      target: { type: "org-all", org: "my-org" },
    });
    expect(parseWizardArguments(["/my-project"])).toEqual({
      target: { type: "project-search", projectSlug: "my-project" },
    });
  });

  test("a target, then an integration", () => {
    expect(parseWizardArguments(["my-org/my-project", "nextjs"])).toEqual({
      target: { type: "explicit", org: "my-org", project: "my-project" },
      integration: "nextjs",
    });
  });

  test("a bare project or org slug before an integration is the target", () => {
    expect(parseWizardArguments(["my-project", "nextjs"])).toEqual({
      target: { type: "project-search", projectSlug: "my-project" },
      integration: "nextjs",
    });
  });

  test("a bare slug alone is read as an integration, so it must be one", () => {
    expect(() => parseWizardArguments(["my-project"])).toThrow(
      new ValidationError(
        "Unknown integration 'my-project'. Pick one of: react-native, flutter, ios, apple-snapshots, angular, android, nextjs, nuxt, remix, react-router, sveltekit, cloudflare, sourcemaps.\n" +
          "  To name an org or project instead, write it as <org>/<project>, <org>/ or /<project>.\n" +
          "  Usage: sentry wizard [<org>/<project>] [<integration>]",
        "integration",
      ),
    );
  });

  test("a project named like an integration is written with its org", () => {
    expect(parseWizardArguments(["my-org/nextjs"])).toEqual({
      target: { type: "explicit", org: "my-org", project: "nextjs" },
    });
    expect(parseWizardArguments(["my-org/nextjs", "nextjs"])).toEqual({
      target: { type: "explicit", org: "my-org", project: "nextjs" },
      integration: "nextjs",
    });
    expect(parseWizardArguments(["/nextjs"])).toEqual({
      target: { type: "project-search", projectSlug: "nextjs" },
    });
  });

  test("an unknown integration after a target", () => {
    expect(() => parseWizardArguments(["my-org/my-project", "cobol"])).toThrow(
      "Unknown integration 'cobol'.",
    );
  });

  test.each([
    "react-native",
    "reactNative",
    "ReactNative",
    "react_native",
    "REACT-NATIVE",
    "reactnative",
  ])("%s is the react-native integration", (spelling) => {
    expect(parseWizardArguments([spelling])).toEqual({
      target: { type: "auto-detect" },
      integration: "react-native",
    });
    expect(parseWizardArguments(["my-org/my-project", spelling])).toEqual({
      target: { type: "explicit", org: "my-org", project: "my-project" },
      integration: "react-native",
    });
  });

  test("any spelling of an integration is never a target", () => {
    expect(() => parseWizardArguments(["NextJS", "remix"])).toThrow(
      "'NextJS' is an integration, and the wizard sets up one at a time.",
    );
  });

  test("integrations match only case and -, _ or . differences", () => {
    for (const spelling of ["NextJS", "next.js", "Next.js", "next-js"]) {
      expect(parseWizardArguments([spelling])).toMatchObject({
        integration: "nextjs",
      });
    }
    expect(() => parseWizardArguments(["next js"])).toThrow(
      "Unknown integration 'next js'.",
    );
    expect(() => parseWizardArguments(["nextjs,remix"])).toThrow(
      "Unknown integration 'nextjs,remix'.",
    );
  });

  test("exactly one integration", () => {
    expect(() => parseWizardArguments(["nextjs", "remix"])).toThrow(
      "'nextjs' is an integration, and the wizard sets up one at a time.\n" +
        "  To name a project or org called 'nextjs', write it as <org>/nextjs, nextjs/ or /nextjs.",
    );
  });

  test("too many arguments", () => {
    expect(() =>
      parseWizardArguments(["my-org/my-project", "nextjs", "remix"]),
    ).toThrow(
      "Too many arguments: remix. Expected: sentry wizard [<org>/<project>] [<integration>]",
    );
  });
});

describe("sentry wizard", () => {
  test("runs the integration for the target", async () => {
    await runWizardCommand({}, "my-org/my-project", "nextjs");

    expect(nextjsOptions()).toEqual({
      telemetryEnabled: true,
      target: { type: "explicit", org: "my-org", project: "my-project" },
      forceInstall: false,
      ignoreGitChanges: false,
      spotlight: false,
    });
  });

  test("--app-target and --hosted-test-target reach the Apple Snapshots flow", async () => {
    runAppleSnapshotsWizard.mockResolvedValue(undefined);

    await runWizardCommand(
      { "app-target": "App", "hosted-test-target": "AppTests" },
      "apple-snapshots",
    );

    expect(runAppleSnapshotsWizard).toHaveBeenCalledWith(
      expect.objectContaining({
        appTarget: "App",
        hostedTestTarget: "AppTests",
      }),
    );
  });

  test("--force both force-installs and skips the uncommitted changes prompt", async () => {
    await runWizardCommand({ force: true }, "nextjs");

    expect(nextjsOptions()).toMatchObject({
      forceInstall: true,
      ignoreGitChanges: true,
    });
  });

  /**
   * Run `sentry wizard` from its command line and return the answer each
   * flag gave `flow` (the Next.js flow by default): `true`/`false`, or
   * `"asked"` when unset.
   */
  async function answersSeenByFlow(
    argv: string[],
    flow = runNextjsWizard,
  ): Promise<Record<WizardAnswerFlag, boolean | "asked">> {
    const seen: Partial<Record<WizardAnswerFlag, boolean | "asked">> = {};
    flow.mockImplementation(async () => {
      for (const flag of WIZARD_ANSWER_FLAG_NAMES) {
        const ask = vi.fn(async () => true);
        // oxlint-disable-next-line no-await-in-loop -- the flow asks one flag at a time, like the real wizard
        const answer = await answerOrAsk(flag, ask);
        seen[flag] = ask.mock.calls.length > 0 ? "asked" : answer;
      }
    });
    const context = {
      process,
      env: process.env,
      stdout: { write: vi.fn<Writer["write"]>(() => true) },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      stdin: process.stdin,
      cwd: "/tmp",
      homeDir: "/tmp",
      configDir: "/tmp",
    } as unknown as SentryContext;
    const app = buildApplication(wizardCommand, {
      name: "sentry wizard",
      scanner: { caseStyle: "allow-kebab-for-camel" },
    });
    await run(app, argv, context);
    return seen as Record<WizardAnswerFlag, boolean | "asked">;
  }

  test("--<flag> answers yes, --no-<flag> answers no, and an unset flag asks", async () => {
    const seen = await answersSeenByFlow([
      "nextjs",
      "--replay",
      "--no-logs",
      "--no-example-page",
    ]);

    expect(seen).toEqual({
      tracing: "asked",
      replay: true,
      logs: false,
      profiling: "asked",
      feedback: "asked",
      "instrumentation-api": "asked",
      "example-page": false,
      "example-component": "asked",
      "pod-install": "asked",
      "update-packages": "asked",
      "run-formatters": "asked",
      mcp: "asked",
    });
  });

  test("a flow that hands over to another wizard keeps the answers", async () => {
    // As `sentry wizard sourcemaps` does when it redirects to SvelteKit.
    runNextjsWizard.mockImplementation((options) =>
      runWizard({
        integration: "sveltekit",
        wizardOptions: options as WizardOptions,
      }),
    );

    const seen = await answersSeenByFlow(
      ["nextjs", "--no-replay"],
      runSvelteKitWizard,
    );

    expect(seen.replay).toBe(false);
  });

  test("a later run doesn't keep an earlier run's answers", async () => {
    await answersSeenByFlow(["nextjs", "--tracing"]);

    const seen = await answersSeenByFlow(["nextjs"]);

    expect(Object.values(seen).every((answer) => answer === "asked")).toBe(
      true,
    );
  });

  test.each([
    ["1", true],
    ["true", true],
    ["http://localhost:8969/stream", true],
    ["0", false],
    ["false", false],
    ["off", false],
    ["", false],
  ])("SENTRY_SPOTLIGHT=%j sets Spotlight mode to %s", async (value, on) => {
    vi.stubEnv("SENTRY_SPOTLIGHT", value);

    await runWizardCommand({}, "nextjs");

    expect(nextjsOptions()).toMatchObject({ spotlight: on });
  });

  test.each([true, false])(
    "telemetry follows isTelemetryEnabled() (%s)",
    async (enabled) => {
      isTelemetryEnabled.mockReturnValue(enabled);

      await runWizardCommand({}, "nextjs");

      expect(nextjsOptions()).toMatchObject({ telemetryEnabled: enabled });
    },
  );

  test.each([
    ["remix", runRemixWizard],
    ["react-router", runReactRouterWizard],
    ["sveltekit", runSvelteKitWizard],
  ])("runs the %s wizard", async (integration, runner) => {
    await runWizardCommand({}, "acme/my-project", integration);

    expect(runner).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { type: "explicit", org: "acme", project: "my-project" },
      }),
    );
  });

  const unported = INTEGRATION_IDS.find((id) => !hasWizardRunner(id));

  test.runIf(unported)(
    "reports an integration this version can't set up yet",
    async () => {
      await expect(runWizardCommand({}, unported ?? "")).rejects.toThrow(
        `The ${unported} wizard is not available in this version yet.`,
      );
    },
  );

  test("exits with the wizard's code when it stops", async () => {
    runNextjsWizard.mockRejectedValue(new WizardExitError(0));

    await runWizardCommand({}, "nextjs");

    expect(process.exitCode).toBe(0);
  });

  test("exits with code 1 when the wizard can't continue", async () => {
    runNextjsWizard.mockRejectedValue(new WizardExitError(1));

    await runWizardCommand({}, "nextjs");

    expect(process.exitCode).toBe(1);
  });
});
