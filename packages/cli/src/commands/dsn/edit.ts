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
import {
  type ParsedOrgProject,
  parseOrgProjectInput,
} from "../../lib/arg-parsing.js";
import { buildCommand, numberParser } from "../../lib/command.js";
import {
  choiceParser,
  ORG_PROJECT_TARGET,
  parseText,
} from "../../lib/completion-target.js";
import { parseDsn } from "../../lib/dsn/parser.js";
import {
  ApiError,
  ResolutionError,
  ValidationError,
} from "../../lib/errors.js";
import { formatDsnKey, toDsnKeyOutput } from "../../lib/formatters/dsn.js";
import { colorTag, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { ID_KINDS, parseIdArgument } from "../../lib/id-arguments.js";
import { logger } from "../../lib/logger.js";
import { omitUndefined } from "../../lib/omit-undefined.js";
import {
  type BoundArguments,
  boundArguments,
} from "../../lib/positional-parse.js";
import { resolveProjectBoundTarget } from "../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../lib/sentry-url-parser.js";
import type { DsnEditOutput, DsnKeyOutput } from "../../output-schemas/dsn.js";

const usageHint = () => sentry`dsn edit <org>/<project> <key-id-or-dsn>`;

/** Values of `--status`, named like the alert `edit` commands' `--status`. */
const DSN_STATUSES = ["active", "disabled"] as const;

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

/** Longest rate limit window Sentry accepts, in seconds (one day). */
const MAX_RATE_LIMIT_WINDOW = 86_400;

type EditFlags = {
  readonly name?: string;
  readonly status?: (typeof DSN_STATUSES)[number];
  readonly "rate-limit-count"?: number;
  readonly "rate-limit-window"?: number;
  readonly "no-rate-limit"?: boolean;
  readonly "loader-sdk-version"?: string;
  readonly "loader-performance"?: boolean;
  readonly "loader-replay"?: boolean;
  readonly "loader-debug"?: boolean;
  readonly "loader-feedback"?: boolean;
  readonly "loader-logs-and-metrics"?: boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

/** `dsn edit`'s positionals, parsed. */
type EditInput = {
  readonly target: ParsedOrgProject;
  readonly keyId: string;
  /** Warnings to log, such as for reversed arguments */
  readonly warnings: readonly string[];
  /** Server of a pasted Sentry URL, for `applySentryUrlContext` */
  readonly baseUrl?: string;
};

/** The key to edit and the project it belongs to. */
type ResolvedKey = { org: string; project: string; keyId: string };

type EditArguments = BoundArguments<EditInput, ResolvedKey>;

/**
 * Parse `[<org>/<project>] <key-id>` like every ID-taking command. A public
 * DSN, as `dsn list` prints it, stands for its key: the key ID is the DSN's
 * public key.
 */
function parseEditInput(args: readonly string[]): EditInput {
  const { target, id, warnings, baseUrl } = parseIdArgument(
    args.map((arg) => parseDsn(arg.trim())?.publicKey ?? arg),
    ID_KINDS.dsnKey,
    { usageHint: usageHint(), needsProject: true },
  );
  const input = parseOrgProjectInput(target);
  return omitUndefined({
    target: input.parsed,
    keyId: id,
    warnings,
    baseUrl: baseUrl ?? input.baseUrl,
  });
}

/** The key's settings to send; omitted ones stay as they are. */
function buildUpdate(flags: EditFlags): ProjectDsnUpdate {
  const count = flags["rate-limit-count"];
  const window = flags["rate-limit-window"];
  if ((count === undefined) !== (window === undefined)) {
    throw new ValidationError(
      "Pass --rate-limit-count and --rate-limit-window together to set a rate limit.",
      count === undefined ? "rate-limit-count" : "rate-limit-window",
    );
  }
  if (flags["no-rate-limit"] && count !== undefined) {
    throw new ValidationError(
      "--no-rate-limit removes the rate limit; don't combine it with --rate-limit-count or --rate-limit-window.",
      "no-rate-limit",
    );
  }
  if (count !== undefined && !(Number.isInteger(count) && count > 0)) {
    throw new ValidationError(
      "--rate-limit-count must be a whole number above 0. To remove the rate limit, pass --no-rate-limit.",
      "rate-limit-count",
    );
  }
  if (
    window !== undefined &&
    !(Number.isInteger(window) && window > 0 && window <= MAX_RATE_LIMIT_WINDOW)
  ) {
    throw new ValidationError(
      `--rate-limit-window must be a whole number of seconds from 1 to ${MAX_RATE_LIMIT_WINDOW}.`,
      "rate-limit-window",
    );
  }
  const name = flags.name?.trim();
  if (name === "") {
    throw new ValidationError("--name can't be blank.", "name");
  }

  // Sentry merges these into the key's current Loader Script options
  const loader = omitUndefined({
    hasPerformance: flags["loader-performance"],
    hasReplay: flags["loader-replay"],
    hasDebug: flags["loader-debug"],
    hasFeedback: flags["loader-feedback"],
    hasLogsAndMetrics: flags["loader-logs-and-metrics"],
  });

  let rateLimit: ProjectDsnUpdate["rateLimit"];
  if (flags["no-rate-limit"]) {
    // Sentry removes the limit when either field is null
    rateLimit = { count: null, window: null };
  } else if (count !== undefined && window !== undefined) {
    rateLimit = { count, window };
  }

  const update: ProjectDsnUpdate = omitUndefined({
    name,
    isActive:
      flags.status === undefined ? undefined : flags.status === "active",
    rateLimit,
    browserSdkVersion: flags["loader-sdk-version"] as
      | ProjectDsnUpdate["browserSdkVersion"]
      | undefined,
    dynamicSdkLoaderOptions:
      Object.keys(loader).length > 0 ? loader : undefined,
  });
  if (Object.keys(update).length === 0) {
    throw new ValidationError(
      "Pass at least one setting to change, such as --name, --status, --rate-limit-count with --rate-limit-window, --no-rate-limit, --loader-sdk-version, or a --[no-]loader-* flag.",
    );
  }
  return update;
}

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
      "Name the key by its ID or its public DSN, as `dsn list` prints it. The key " +
      "ID is the DSN's public key, the part before `@`.\n\n" +
      "`--status disabled` makes Sentry reject events sent with the key. Rate " +
      "limits need a plan that includes DSN rate limits; Sentry ignores them " +
      "otherwise, and the JSON output lists the change under `warnings`. " +
      "Each `--loader-*` flag turns a Loader Script option on, and " +
      "its `--no-loader-*` form turns it off.\n\n" +
      "Needs the project:write scope.",
    examples: [
      {
        description: "Rename a key",
        run: "dsn edit my-org/my-project 0123456789abcdef0123456789abcdef --name Production",
      },
      {
        description: "Disable a key, naming it by its DSN",
        run: "dsn edit my-org/my-project https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42 --status disabled",
      },
      {
        description: "Accept at most 1000 events per hour",
        run: "dsn edit my-org/my-project 0123456789abcdef0123456789abcdef --rate-limit-count 1000 --rate-limit-window 3600",
      },
      {
        description: "Remove the rate limit",
        run: "dsn edit my-org/my-project 0123456789abcdef0123456789abcdef --no-rate-limit",
      },
      {
        description:
          "Turn on Session Replay and turn off debug in the Loader Script",
        run: "dsn edit my-org/my-project 0123456789abcdef0123456789abcdef --loader-replay --no-loader-debug",
      },
    ],
  },
  output: {
    human: formatEdited,
    schema: DsnEditOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      placeholder: "org/project/key-id",
      brief: "[<org>/<project>] <key-id> or <dsn> - Key ID or public DSN",
      kind: ORG_PROJECT_TARGET,
      parse: parseEditInput,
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
        return { org, project, keyId: input.keyId };
      },
    }),
    flags: {
      name: {
        kind: "parsed",
        parse: parseText,
        optional: true,
        brief: "New key name (up to 64 characters)",
      },
      status: {
        kind: "enum",
        values: DSN_STATUSES,
        optional: true,
        brief: "Key status: active accepts events, disabled rejects them",
      },
      "rate-limit-count": {
        kind: "parsed",
        parse: numberParser,
        optional: true,
        brief: "Events accepted per window (with --rate-limit-window)",
      },
      "rate-limit-window": {
        kind: "parsed",
        parse: numberParser,
        optional: true,
        brief:
          "Rate limit window in seconds, up to 86400 (with --rate-limit-count)",
      },
      "no-rate-limit": {
        kind: "boolean",
        optional: true,
        withNegated: false,
        brief: "Remove the rate limit",
      },
      "loader-sdk-version": {
        kind: "parsed",
        parse: choiceParser(LOADER_SDK_VERSIONS),
        optional: true,
        brief:
          "JavaScript SDK version the Loader Script serves, such as latest or 10.x",
      },
      "loader-performance": {
        kind: "boolean",
        optional: true,
        brief: "Loader Script: tracing (performance monitoring)",
      },
      "loader-replay": {
        kind: "boolean",
        optional: true,
        brief: "Loader Script: Session Replay",
      },
      "loader-debug": {
        kind: "boolean",
        optional: true,
        brief: "Loader Script: debug bundle with SDK logging",
      },
      "loader-feedback": {
        kind: "boolean",
        optional: true,
        brief: "Loader Script: User Feedback",
      },
      "loader-logs-and-metrics": {
        kind: "boolean",
        optional: true,
        brief: "Loader Script: logs and metrics (SDK 10.0.0 or later)",
      },
    },
  },
  async *func(this: SentryContext, flags: EditFlags, target: EditArguments) {
    const update = buildUpdate(flags);
    const { org, project, keyId } = await target.resolved;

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
