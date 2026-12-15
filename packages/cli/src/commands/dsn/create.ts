/**
 * sentry dsn create
 *
 * Create a client key (DSN) for an existing project.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { DsnCreateOutputSchema } from "../../generated/output-schemas/dsn.js";
import { createProjectDsn } from "../../lib/api/projects.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ORG_PROJECT_TARGET } from "../../lib/completion-target.js";
import { formatDsnKey, toDsnKeyOutput } from "../../lib/formatters/dsn.js";
import { renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { DRY_RUN_ALIASES, DRY_RUN_FLAG } from "../../lib/mutate-command.js";
import { logger } from "../../lib/logger.js";
import {
  type BoundArguments,
  boundArguments,
} from "../../lib/positional-parse.js";
import { resolveProjectBoundTarget } from "../../lib/resolve-target.js";
import { applySentryUrlContext } from "../../lib/sentry-url-parser.js";
import type { DsnKeyOutput } from "../../output-schemas/dsn.js";
import { type DsnKeyInput, parseDsnKeyInput } from "./arguments.js";

const usageHint = () => sentry`dsn create <org>/<project>/<name>`;

/** JSON output: the created key, or the `--dry-run` preview. */
type CreateResult =
  | (DsnKeyOutput & { readonly dryRun?: false })
  | {
      readonly dryRun: true;
      readonly org: string;
      readonly project: string;
      readonly name: string;
    };

/** The project to create the key in, and its name. */
type CreateTarget = { org: string; project: string; name: string };

type CreateArguments = BoundArguments<DsnKeyInput, CreateTarget>;

type CreateFlags = {
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

function formatDsnCreated(result: CreateResult): string {
  if (result.dryRun) {
    return renderMarkdown(
      `Would create DSN ${inlineCode(result.name)} in **${text(`${result.org}/${result.project}`)}**. (dry run)`,
    );
  }
  return formatDsnKey(result, "DSN created");
}

export const createCommand = buildCommand({
  docs: {
    brief: "Create a DSN",
    fullDescription:
      "Create a client key (DSN) for an existing project, such as a separate key " +
      "for production: `<org>/<project>/<name>`, or `<name>` alone in a " +
      "project the CLI detects. For a name with a slash, pass the project " +
      "first: `<org>/<project> 'EU/Prod'`.\n\n" +
      "`project create` already creates a DSN for a new project. Change the " +
      "new key's settings with `dsn edit`.\n\n" +
      "Needs the project:write scope.",
    examples: [
      {
        description: "Create a DSN named Production for a project",
        run: "dsn create my-org/my-project/Production",
      },
      {
        description: "Create a DSN for the detected project",
        run: "dsn create Staging",
      },
      {
        description: "Print the new DSN only",
        run: "dsn create my-org/my-project/CI --json --fields dsn",
      },
      {
        description: "Preview without creating",
        run: "dsn create my-org/my-project/Production --dry-run",
      },
    ],
  },
  output: {
    human: formatDsnCreated,
    schema: DsnCreateOutputSchema,
  },
  parameters: {
    positional: boundArguments({
      placeholder: "org/project/name",
      brief: "[<org>/<project>/]<name> - Name of the new key",
      kind: ORG_PROJECT_TARGET,
      parse: (args) => parseDsnKeyInput(args, usageHint(), { dsn: false }),
      resolve: async (input, context: SentryContext): Promise<CreateTarget> => {
        if (input.baseUrl) {
          applySentryUrlContext(input.baseUrl);
        }
        for (const warning of input.warnings) {
          logger.warn(warning);
        }
        const { org, project } = await resolveProjectBoundTarget(
          input.target,
          context.cwd,
          "dsn create",
          { usageHint: usageHint() },
        );
        // A name that looks like a key ID is still a name here
        return { org, project, name: input.key.name ?? input.key.id };
      },
    }),
    flags: {
      "dry-run": DRY_RUN_FLAG,
    },
    aliases: { ...DRY_RUN_ALIASES },
  },
  async *func(
    this: SentryContext,
    flags: CreateFlags,
    target: CreateArguments,
  ) {
    const { org, project, name } = await target.resolved;

    if (flags["dry-run"]) {
      yield new CommandOutput<CreateResult>({
        dryRun: true as const,
        org,
        project,
        name,
      });
      return { hint: "Dry run — no DSN was created." };
    }

    const key = await createProjectDsn(org, project, name);
    yield new CommandOutput<CreateResult>(toDsnKeyOutput(key, org, project));
    return {
      hint: `Change its settings with ${sentry`dsn edit ${org}/${project}/${key.id}`}`,
    };
  },
});
