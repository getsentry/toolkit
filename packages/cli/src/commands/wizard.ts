/**
 * sentry wizard
 *
 * Run the interactive setup wizard of a framework or platform: it installs
 * the Sentry SDK, writes its config files, and sets up source map or debug
 * file uploads in the current project. Ported from `@sentry/wizard`.
 *
 * The wizard logs in with the CLI's own login instead of the old browser
 * hand-off, so `auth: false` here: a run in Spotlight mode needs no login at
 * all.
 */

import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import type { SentryContext } from "../context.js";
import { WizardOutputSchema } from "../generated/output-schemas/wizard.js";
import { sentry } from "../lib/app-identity.js";
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../lib/arg-parsing.js";
import { buildCommand } from "../lib/command.js";
import {
  ORG_PROJECT_TARGET,
  parseFilePath,
  parseText,
} from "../lib/completion-target.js";
import { getEnv } from "../lib/env.js";
import { ValidationError, WizardExitError } from "../lib/errors.js";
import { CommandOutput } from "../lib/formatters/output.js";
import { parseBoolValue } from "../lib/parse-bool.js";
import {
  boundArguments,
  type BoundArguments,
  formatArgs,
  type PositionalArg,
} from "../lib/positional-parse.js";
import { applySentryUrlContext } from "../lib/sentry-url-parser.js";
import { isTelemetryEnabled } from "../lib/telemetry.js";
import {
  INTEGRATION_IDS,
  resolveIntegrationId,
  runWizard,
  type WizardIntegration,
} from "../lib/wizard/run.js";
import { recordWizardRun } from "../lib/wizard/utils/json-output.js";
import {
  answerFlagBrief,
  parseWizardAnswers,
  setWizardAnswers,
  WIZARD_YES_NO_IDS,
  type WizardAnswers,
  type WizardFlagId,
} from "../lib/wizard/utils/answers.js";
import type { WizardOutput } from "../output-schemas/wizard.js";
import { topLevelBrief } from "../top-level-briefs.js";

const ARGS: readonly PositionalArg[] = [
  { name: "org/project", optional: true },
  { name: "integration", optional: true },
];
const usageHint = () => sentry`wizard ${formatArgs(ARGS)}`;

type WizardFlags = {
  readonly json: boolean;
  readonly force: boolean;
  readonly "app-target"?: string;
  readonly "hosted-test-target"?: string;
  readonly answers?: string;
} & Readonly<Partial<Record<WizardFlagId, boolean>>>;

/**
 * One optional boolean flag per yes/no question the wizards ask, generated
 * from their prompts. Unset asks the question; `--<id>` answers yes and
 * `--no-<id>` answers no.
 */
const answerFlags = Object.fromEntries(
  WIZARD_YES_NO_IDS.map((name) => [
    name,
    {
      kind: "boolean",
      brief: answerFlagBrief(name),
      optional: true,
    } as const,
  ]),
) as Record<
  WizardFlagId,
  {
    readonly kind: "boolean";
    readonly brief: string;
    readonly optional: true;
  }
>;

/** The questions `flags` answer, leaving out the flags that are unset. */
function answersFromFlags(flags: WizardFlags): WizardAnswers {
  return Object.fromEntries(
    WIZARD_YES_NO_IDS.flatMap((name) =>
      flags[name] === undefined ? [] : [[name, flags[name]]],
    ),
  );
}

/**
 * The answers in the `--answers` file at `path`, or on stdin for `-`.
 *
 * @throws {ValidationError} When the file can't be read or its answers
 *   don't fit the questions
 */
async function readAnswersFile(
  path: string,
  stdin: NodeJS.ReadStream,
): Promise<WizardAnswers> {
  let content: string;
  try {
    content = path === "-" ? await text(stdin) : await readFile(path, "utf-8");
  } catch (error) {
    throw new ValidationError(
      `Could not read the --answers file ${path}: ${(error as Error).message}`,
      "answers",
    );
  }
  return parseWizardAnswers(content);
}

/** Parsed `sentry wizard` arguments. */
export type WizardInput = {
  /** The org and project to set up; auto-detect means the user picks */
  readonly target: ParsedOrgProject;
  /** Server of a pasted Sentry URL, applied when the arguments resolve */
  readonly baseUrl?: string;
  /** The integration to set up; the user picks when unset */
  readonly integration?: WizardIntegration;
};

/** The arguments of `sentry wizard`. */
export type WizardArguments = BoundArguments<WizardInput, WizardInput>;

/**
 * The error for an argument in the integration position that names none.
 *
 * @param hint - Extra line saying how to name a target instead
 */
function unknownIntegration(value: string, hint = ""): ValidationError {
  return new ValidationError(
    `Unknown integration '${value}'. Pick one of: ${INTEGRATION_IDS.join(", ")}.\n` +
      `${hint}  Usage: ${usageHint()}`,
    "integration",
  );
}

/**
 * Parse the positionals of `sentry wizard`: `[<org>/<project>] [<integration>]`.
 * Has no side effects.
 *
 * - No arguments: the user picks both.
 * - One argument: a bare word is the integration. A target always has a `/`
 *   (`<org>/<project>`, `<org>/`, `/<project>`) or is a Sentry URL.
 * - Two arguments: the target, then the integration. The first may be any
 *   target form, including a bare project or org slug, except an
 *   integration id.
 *
 * Integrations match in any case and with or without `-`/`_`/`.` separators
 * (`react-native`, `reactNative`, `react_native`, `next.js`). A bare integration, in
 * any of these spellings, is never a target, in either position: an org or
 * project spelled like one is written `<org>/nextjs`, `nextjs/` or
 * `/nextjs`.
 *
 * @throws {ValidationError} For more than two arguments, an unknown
 *   integration, two integrations, or a malformed target
 */
export function parseWizardArguments(args: readonly string[]): WizardInput {
  const [first, second, ...extra] = args;
  if (extra.length > 0) {
    throw new ValidationError(
      `Too many arguments: ${extra.join(" ")}. Expected: ${usageHint()}`,
      "positional",
    );
  }
  if (first === undefined) {
    return { target: { type: "auto-detect" } };
  }
  const firstIntegration = resolveIntegrationId(first);
  let integration: WizardIntegration | undefined;
  if (second === undefined) {
    if (firstIntegration) {
      return { target: { type: "auto-detect" }, integration: firstIntegration };
    }
    if (!first.includes("/")) {
      throw unknownIntegration(
        first,
        "  To name an org or project instead, write it as <org>/<project>, <org>/ or /<project>.\n",
      );
    }
  } else if (firstIntegration) {
    throw new ValidationError(
      `'${first}' is an integration, and the wizard sets up one at a time.\n` +
        `  To name a project or org called '${first}', write it as <org>/${first}, ${first}/ or /${first}.\n` +
        `  Usage: ${usageHint()}`,
      "integration",
    );
  } else {
    integration = resolveIntegrationId(second);
    if (!integration) {
      throw unknownIntegration(second);
    }
  }
  const { parsed, baseUrl } = parseOrgProjectInput(first);
  return {
    target: parsed,
    ...(baseUrl && { baseUrl }),
    ...(integration && { integration }),
  };
}

/**
 * Whether `SENTRY_SPOTLIGHT` turns on Spotlight mode. Like the Sentry SDKs,
 * any value but an empty or false-like one (`0`, `false`, `off`, …) counts,
 * including a Spotlight URL.
 */
function isSpotlightEnabled(): boolean {
  const value = getEnv()["SENTRY_SPOTLIGHT"]?.trim();
  return value ? parseBoolValue(value) !== false : false;
}

export const wizardCommand = buildCommand({
  auth: false,
  docs: {
    brief: topLevelBrief("wizard"),
    fullDescription:
      "Set up Sentry in the project in the current directory. The wizard " +
      "asks you a few questions, installs the Sentry SDK for your framework, " +
      "writes its configuration, and sets up source map or debug file " +
      "uploads.\n\n" +
      "It logs in with your `sentry auth login` account (or starts a login) " +
      "on the Sentry instance the rest of the CLI uses, and lets you pick or " +
      "create the Sentry project to send data to. Pass `<org>/<project>` " +
      "first to skip those questions, or `<org>/` to pick only the project. " +
      "Pass an integration, such as `nextjs`, to skip the integration " +
      `picker. Integrations: ${INTEGRATION_IDS.join(", ")}. Any case and ` +
      "`-`, `_` or `.` separators work, so `reactNative` and `react_native` " +
      "are `react-native`, and `next.js` is `nextjs`.\n\n" +
      "An integration id is never read as a project or org, and a single " +
      "bare word is always read as an integration. To name a project or " +
      "org, write it with a `/`: `my-org/my-project`, `my-org/`, or " +
      "`/my-project` (for a project spelled like an integration, " +
      "`my-org/nextjs`).\n\n" +
      "Every question has an id. A yes/no question's flag is named after " +
      "it: `--replay` answers yes and `--no-replay` answers no, in every " +
      "wizard that asks it. `--answers <file>` answers any question, from a " +
      "JSON object keyed by question id, such as " +
      '`{"tracing": true, "package-manager": "pnpm"}`; `--answers -` reads ' +
      "it from standard input. A flag wins over the file, and the wizard " +
      "still asks the questions nothing answered.\n\n" +
      "With `--json`, the wizard asks nothing and writes one JSON object " +
      "to standard output when it ends, instead of its terminal output: the " +
      "outcome, the packages installed, the files changed, the `question` " +
      "it stopped at, if any, and its `messages`. A question nothing " +
      "answered stops the run with exit code 1, and `rerun` says how to run " +
      "again: the `target` to pass, and `answers` that keep what the run did. " +
      "Add the question's answer under its `id` and pass them to " +
      "`--answers -`.\n\n" +
      "Set `SENTRY_SPOTLIGHT=1` to set up Spotlight for local development " +
      "instead, without a Sentry account or login. Use the global " +
      "`--verbose` flag for the wizard's debug output.\n\n" +
      "The wizard changes files in your project. To have a coding agent set " +
      "up Sentry instead, run `sentry init`, which prints the agent's setup " +
      "guide and changes nothing.",
    examples: [
      {
        description: "Pick an integration and a project, then set it up",
        run: "wizard",
      },
      {
        description: "Set up Next.js, picking the project",
        run: "wizard nextjs",
      },
      {
        description: "Set up Next.js for a known org and project",
        run: "wizard my-org/my-project nextjs",
      },
      {
        description:
          "Set up Next.js without a terminal, with the answers in a file",
        run: "wizard my-org/my-project nextjs --answers answers.json",
      },
      {
        description:
          "Set up Next.js for a script or agent, writing a JSON object",
        run: "wizard my-org/my-project nextjs --answers answers.json --json",
      },
      {
        description:
          "Answer the question a --json run stopped at, and run it again",
        run: [
          {
            args: "wizard my-org/my-project nextjs --answers answers.json --json",
            suffix: " > run.json",
          },
          {
            prefix: `jq '.rerun.answers + {"tunnel-route": true}' run.json | `,
            args: 'wizard "$(jq -r .rerun.target run.json)" nextjs --answers - --json',
          },
        ],
      },
      {
        description: "Set up Next.js for Spotlight, without a Sentry account",
        run: { prefix: "SENTRY_SPOTLIGHT=1 ", args: "wizard nextjs" },
      },
    ],
  },
  output: {
    // Only --json yields: a person sees the wizard's own terminal output.
    human: (_output: WizardOutput) => "",
    schema: WizardOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      args: ARGS,
      brief:
        "<org>/<project> to set up (skips the project picker), then the integration (skips the integration picker)",
      kind: ORG_PROJECT_TARGET,
      parse: parseWizardArguments,
      // The org and project resolve after the wizard logs in; only a pasted
      // URL's server applies here, before the login picks an instance.
      resolve: async (input) => {
        if (input.baseUrl) {
          applySentryUrlContext(input.baseUrl);
        }
        return input;
      },
    }),
    flags: {
      force: {
        kind: "boolean",
        brief:
          "Change a project with uncommitted changes without asking, and install the SDK even when the package manager's checks fail",
        default: false,
      },
      "app-target": {
        kind: "parsed",
        parse: parseText,
        optional: true,
        brief:
          "Xcode app target that SnapshotPreviews uses, instead of picking one (apple-snapshots only)",
      },
      "hosted-test-target": {
        kind: "parsed",
        parse: parseText,
        optional: true,
        brief:
          "Hosted XCTest target that renders the snapshots, instead of picking one (apple-snapshots only)",
      },
      answers: {
        kind: "parsed",
        parse: parseFilePath,
        optional: true,
        placeholder: "file",
        brief:
          'JSON file of answers to the wizard\'s questions, keyed by question id ("-" reads standard input)',
      },
      ...answerFlags,
    },
    aliases: { f: "force" },
  },
  async *func(this: SentryContext, flags: WizardFlags, args: WizardArguments) {
    const { target, integration } = await args.resolved;
    const fromFile =
      flags.answers === undefined
        ? {}
        : await readAnswersFile(flags.answers, this.stdin);
    setWizardAnswers(answersFromFlags(flags), fromFile);
    const run = () =>
      runWizard({
        integration,
        wizardOptions: {
          telemetryEnabled: isTelemetryEnabled(),
          target,
          forceInstall: flags.force,
          ignoreGitChanges: flags.force,
          spotlight: isSpotlightEnabled(),
        },
        appleSnapshotsTargets: {
          appTarget: flags["app-target"],
          hostedTestTarget: flags["hosted-test-target"],
        },
      });
    try {
      if (flags.json) {
        const outcome = await recordWizardRun(this.cwd, run);
        yield new CommandOutput(outcome.output);
        if (outcome.failed) {
          throw outcome.error;
        }
      } else {
        await run();
      }
    } catch (error) {
      if (!(error instanceof WizardExitError)) {
        throw error;
      }
      // The wizard already explained why it stopped.
      process.exitCode = error.exitCode;
    }
  },
});
