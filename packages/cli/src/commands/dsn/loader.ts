/**
 * sentry dsn loader
 *
 * Change a client key's (DSN's) JavaScript Loader Script settings.
 */

import type { SentryContext } from "../../context.js";
import { DsnKeyOutputSchema } from "../../generated/output-schemas/dsn.js";
import type { ProjectDsnUpdate } from "../../lib/api/projects.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { choiceParser } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import { formatDsnKey } from "../../lib/formatters/dsn.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { omitUndefined } from "../../lib/omit-undefined.js";
import type { DsnKeyOutput } from "../../output-schemas/dsn.js";
import {
  type DsnKeyArguments,
  dsnKeyPositional,
  updateDsnKey,
} from "./arguments.js";

const usageHint = () => sentry`dsn loader <org>/<project>/<key> --replay`;

/**
 * JavaScript SDK versions the Loader Script serves, for completion. Sentry
 * validates the value, and the API schema lists fewer than it accepts.
 */
const LOADER_SDK_VERSIONS = [
  "latest",
  "11.x",
  "10.x",
  "9.x",
  "8.x",
  "7.x",
] as const;

/** Each Loader Script option's flag, and the option it turns on or off. */
const LOADER_OPTIONS = {
  performance: {
    option: "hasPerformance",
    brief: "Tracing (performance monitoring)",
  },
  replay: { option: "hasReplay", brief: "Session Replay" },
  debug: { option: "hasDebug", brief: "Debug bundle with SDK logging" },
  feedback: { option: "hasFeedback", brief: "User Feedback" },
  "logs-and-metrics": {
    option: "hasLogsAndMetrics",
    brief: "Logs and metrics (SDK 10.0.0 or later)",
  },
} as const;

type LoaderOption = keyof typeof LOADER_OPTIONS;

const OPTION_FLAGS = Object.keys(LOADER_OPTIONS) as LoaderOption[];

type LoaderFlags = Partial<Record<LoaderOption, boolean>> & {
  readonly "sdk-version"?: string;
  readonly json: boolean;
  readonly fields?: string[];
};

/**
 * The API update for `flags`.
 *
 * @throws {ValidationError} When no setting is given
 */
function toLoaderUpdate(flags: LoaderFlags): ProjectDsnUpdate {
  // Sentry merges these into the key's current options
  const options = Object.fromEntries(
    OPTION_FLAGS.flatMap((flag) =>
      flags[flag] === undefined
        ? []
        : [[LOADER_OPTIONS[flag].option, flags[flag]]],
    ),
  );
  const update: ProjectDsnUpdate = omitUndefined({
    browserSdkVersion: flags["sdk-version"] as
      | ProjectDsnUpdate["browserSdkVersion"]
      | undefined,
    dynamicSdkLoaderOptions:
      Object.keys(options).length > 0 ? options : undefined,
  });
  if (Object.keys(update).length === 0) {
    throw new ValidationError(
      "Pass at least one Loader Script setting, such as --replay, --no-debug, or --sdk-version 10.x.",
    );
  }
  return update;
}

export const loaderCommand = buildCommand({
  docs: {
    brief: "Change a DSN's Loader Script settings",
    fullDescription:
      "Change the JavaScript Loader Script settings of a client key (DSN): " +
      "the SDK version it serves and the SDK features it loads. Settings " +
      "you don't pass stay as they are.\n\n" +
      "Each option flag, such as `--replay`, turns the option on, and its " +
      "`--no-` form, such as `--no-replay`, turns it off.\n\n" +
      "Name the key by its ID, its name, or its public DSN, as `dsn list` " +
      "prints it: `<org>/<project>/<key>`, or `<key>` alone in a project the " +
      "CLI detects.\n\n" +
      "Needs the project:write scope.",
    examples: [
      {
        description: "Turn on Session Replay and turn off the debug bundle",
        run: "dsn loader my-org/my-project/Production --replay --no-debug",
      },
      {
        description: "Serve the latest 10.x SDK",
        run: "dsn loader my-org/my-project/Production --sdk-version 10.x",
      },
    ],
  },
  output: {
    human: (key: DsnKeyOutput) =>
      formatDsnKey(key, "DSN Loader Script updated"),
    schema: DsnKeyOutputSchema,
  },
  parameters: {
    positional: dsnKeyPositional({
      command: "dsn loader",
      usageHint,
      placeholder: "org/project/key",
      brief:
        "[<org>/<project>/]<key-id-or-name> or <dsn> - Key ID, name, or public DSN",
    }),
    flags: {
      ...(Object.fromEntries(
        OPTION_FLAGS.map((flag) => [
          flag,
          {
            kind: "boolean",
            brief: LOADER_OPTIONS[flag].brief,
            optional: true,
          },
        ]),
      ) as Record<
        LoaderOption,
        { kind: "boolean"; brief: string; optional: true }
      >),
      "sdk-version": {
        kind: "parsed",
        parse: choiceParser(LOADER_SDK_VERSIONS),
        placeholder: "version",
        optional: true,
        brief: "JavaScript SDK version to serve, such as latest or 10.x",
      },
    },
  },
  async *func(
    this: SentryContext,
    flags: LoaderFlags,
    target: DsnKeyArguments<undefined>,
  ) {
    const update = toLoaderUpdate(flags);
    yield new CommandOutput<DsnKeyOutput>(
      await updateDsnKey(await target.resolved, update),
    );
  },
});
