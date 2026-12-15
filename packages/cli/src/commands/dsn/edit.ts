/**
 * sentry dsn edit
 *
 * Change a client key's (DSN's) name, status, rate limit, and JavaScript
 * Loader Script settings.
 */

import { text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { DsnEditOutputSchema } from "../../generated/output-schemas/dsn.js";
import {
  type ProjectDsnUpdate,
  updateProjectDsn,
} from "../../lib/api/projects.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ORG_PROJECT_TARGET } from "../../lib/completion-target.js";
import { ApiError, ResolutionError } from "../../lib/errors.js";
import { formatDsnKey, toDsnKeyOutput } from "../../lib/formatters/dsn.js";
import { colorTag, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import {
  type BoundArguments,
  boundArguments,
} from "../../lib/positional-parse.js";
import { resolveProjectBoundTarget } from "../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../lib/sentry-url-parser.js";
import type { DsnEditOutput, DsnKeyOutput } from "../../output-schemas/dsn.js";
import {
  type DsnKeyInput,
  type DsnKeyRef,
  parseDsnKeyInput,
  resolveDsnKeyId,
} from "./arguments.js";
import {
  DSN_SETTING_FLAGS,
  type DsnSettings,
  readDsnSettingsFile,
  SETTINGS_FILE_FLAG,
  settingsFromFlags,
  toDsnUpdate,
} from "./settings.js";

const usageHint = () => sentry`dsn edit <org>/<project>/<key-id-or-name>`;

type EditFlags = DsnSettings & {
  readonly settings?: string;
  readonly json: boolean;
  readonly fields?: string[];
};

/** The key to edit and the project it belongs to. */
type ResolvedKey = { org: string; project: string; key: DsnKeyRef };

type EditArguments = BoundArguments<DsnKeyInput, ResolvedKey>;

/** Why `dsn edit` reports a rate limit change Sentry did not save. */
const RATE_LIMIT_NOT_SAVED =
  "Sentry did not save the rate limit change, which needs a plan with DSN rate limits. The other settings were saved.";

/**
 * Whether Sentry kept the old rate limit. It answers 200 and ignores rate
 * limit changes when the project's plan has no per-key rate limits.
 */
function rateLimitIgnored(
  requested: ProjectDsnUpdate["rateLimit"],
  saved: DsnKeyOutput["rateLimit"],
): boolean {
  if (requested === undefined) {
    return false;
  }
  return requested.count === null
    ? saved !== null
    : saved === null ||
        saved.count !== requested.count ||
        saved.window !== requested.window;
}

/** The saved key, then each change Sentry did not save, as `cli upgrade` shows them. */
function formatEdited(result: DsnEditOutput): string {
  const warnings = (result.warnings ?? []).map(
    (warning) => `${colorTag("yellow", "⚠")} ${text(warning)}`,
  );
  const key = formatDsnKey(result, "DSN updated");
  return warnings.length > 0
    ? `${key}\n\n${renderMarkdown(warnings.join("\n"))}`
    : key;
}

export const editCommand = buildCommand({
  docs: {
    brief: "Edit a DSN",
    fullDescription:
      "Change a client key's (DSN's) name, status, rate limit, or JavaScript " +
      "Loader Script settings. Settings you don't pass stay as they are.\n\n" +
      "Name the key by its ID, its name, or its public DSN, as `dsn list` " +
      "prints it: `<org>/<project>/<key>`, or `<key>` alone in a project the " +
      "CLI detects. The key ID is the DSN's public key, the part before `@`. " +
      "For a name with a slash, pass the project first: " +
      "`<org>/<project> 'EU/Prod'`.\n\n" +
      "Each setting is a flag. `--settings <file>` sets any of them from a " +
      "JSON object keyed by flag name, with the values the flags take, such " +
      'as `{"status": "disabled", "rate-limit": "1000/3600", ' +
      '"loader-replay": true}`; `--settings -` reads it from standard input. ' +
      "A flag wins over the file.\n\n" +
      "`--status disabled` makes Sentry reject events sent with the key. Rate " +
      "limits need a plan that includes DSN rate limits; Sentry ignores them " +
      "otherwise, and the JSON output lists the change under `warnings`. " +
      "Each `--loader-*` flag turns a Loader Script option on, and " +
      "its `--no-loader-*` form turns it off.\n\n" +
      "Needs the project:write scope.",
    examples: [
      {
        description: "Rename a key, naming it by its current name",
        run: "dsn edit my-org/my-project/Default --name Production",
      },
      {
        description: "Disable a key, naming it by its DSN",
        run: "dsn edit my-org/my-project https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42 --status disabled",
      },
      {
        description: "Accept at most 1000 events per hour",
        run: "dsn edit my-org/my-project/0123456789abcdef0123456789abcdef --rate-limit 1000/3600",
      },
      {
        description: "Remove the rate limit",
        run: "dsn edit my-org/my-project/Production --rate-limit none",
      },
      {
        description:
          "Turn on Session Replay and turn off debug in the Loader Script",
        run: "dsn edit my-org/my-project/Production --loader-replay --no-loader-debug",
      },
      {
        description: "Apply settings from standard input",
        run: {
          prefix: `echo '{"status": "active", "loader-feedback": true}' | `,
          args: "dsn edit my-org/my-project/Production --settings -",
        },
      },
    ],
  },
  output: {
    human: formatEdited,
    schema: DsnEditOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      placeholder: "org/project/key",
      brief:
        "[<org>/<project>/]<key-id-or-name> or <dsn> - Key ID, name, or public DSN",
      kind: ORG_PROJECT_TARGET,
      parse: (args) => parseDsnKeyInput(args, usageHint(), { dsn: true }),
      resolve: async (input, context: SentryContext): Promise<ResolvedKey> => {
        if (input.baseUrl) {
          applySentryUrlContext(input.baseUrl);
        }
        for (const warning of input.warnings) {
          logger.warn(warning);
        }
        const { org, project } = await resolveProjectBoundTarget(
          input.target,
          context.cwd,
          "dsn edit",
          { usageHint: usageHint() },
        );
        return { org, project, key: input.key };
      },
    }),
    flags: {
      ...DSN_SETTING_FLAGS,
      settings: SETTINGS_FILE_FLAG,
    },
  },
  async *func(this: SentryContext, flags: EditFlags, target: EditArguments) {
    const fromFile =
      flags.settings === undefined
        ? {}
        : await readDsnSettingsFile(flags.settings, this.stdin);
    const update = toDsnUpdate({ ...fromFile, ...settingsFromFlags(flags) });
    const { org, project, key } = await target.resolved;
    const keyId = await resolveDsnKeyId(org, project, key);

    let saved: DsnKeyOutput;
    try {
      saved = toDsnKeyOutput(
        await updateProjectDsn(org, project, keyId, update),
        org,
        project,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        throw new ResolutionError(
          `Client key '${keyId}'`,
          `not found in ${org}/${project}`,
          sentry`dsn list ${org}/${project}`,
          ["Check that the key belongs to this project"],
        );
      }
      throw error;
    }

    yield new CommandOutput<DsnEditOutput>(
      rateLimitIgnored(update.rateLimit, saved.rateLimit)
        ? { ...saved, warnings: [RATE_LIMIT_NOT_SAVED] }
        : saved,
    );
  },
});
