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
import { parseText } from "../../lib/completion-target.js";
import { formatDsnKey, toDsnKeyOutput } from "../../lib/formatters/dsn.js";
import { renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { PROJECT_TARGET_BRIEF } from "../../lib/list-command.js";
import { DRY_RUN_ALIASES, DRY_RUN_FLAG } from "../../lib/mutate-command.js";
import { omitUndefined } from "../../lib/omit-undefined.js";
import {
  type ProjectBoundTarget,
  projectBoundTarget,
} from "../../lib/target-positional.js";
import type { DsnKeyOutput } from "../../output-schemas/dsn.js";

/** JSON output: the created key, or the `--dry-run` preview. */
type CreateResult =
  | (DsnKeyOutput & { readonly dryRun?: false })
  | {
      readonly dryRun: true;
      readonly org: string;
      readonly project: string;
      readonly name?: string;
    };

type CreateFlags = {
  readonly name?: string;
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

function formatDsnCreated(result: CreateResult): string {
  if (result.dryRun) {
    const name = result.name ? ` ${inlineCode(result.name)}` : "";
    return renderMarkdown(
      `Would create DSN${name} in **${text(`${result.org}/${result.project}`)}**. (dry run)`,
    );
  }
  return formatDsnKey(result, "DSN created");
}

export const createCommand = buildCommand({
  docs: {
    brief: "Create a DSN",
    fullDescription:
      "Create a client key (DSN) for an existing project, such as a separate key " +
      "for production. Sentry names the key after its public key when --name is " +
      "not given.\n\n" +
      "`project create` already creates a DSN for a new project.\n\n" +
      "Needs the project:write scope.",
    examples: [
      {
        description: "Create a named DSN for a project",
        run: "dsn create my-org/my-project --name Production",
      },
      {
        description: "Create a DSN for the detected project",
        run: "dsn create --name Staging",
      },
      {
        description: "Print the new DSN only",
        run: "dsn create my-org/my-project --name CI --json --fields dsn",
      },
      {
        description: "Preview without creating",
        run: "dsn create my-org/my-project --name Production --dry-run",
      },
    ],
  },
  output: {
    human: formatDsnCreated,
    schema: DsnCreateOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/project",
          brief: PROJECT_TARGET_BRIEF,
          parse: projectBoundTarget,
          optional: true,
        },
      ],
    },
    flags: {
      name: {
        kind: "parsed",
        parse: parseText,
        optional: true,
        brief: "Key name, such as Production (up to 64 characters)",
      },
      "dry-run": DRY_RUN_FLAG,
    },
    aliases: { ...DRY_RUN_ALIASES },
  },
  async *func(
    this: SentryContext,
    flags: CreateFlags,
    target: ProjectBoundTarget,
  ) {
    const { org, project } = await target.resolved;
    // Sentry names a key with a blank name after its public key too
    const name = flags.name?.trim() || undefined;

    if (flags["dry-run"]) {
      yield new CommandOutput<CreateResult>(
        omitUndefined({ dryRun: true as const, org, project, name }),
      );
      return { hint: "Dry run — no DSN was created." };
    }

    const key = await createProjectDsn(org, project, name);
    yield new CommandOutput<CreateResult>(toDsnKeyOutput(key, org, project));
    return {
      hint: `Change its settings with ${sentry`dsn edit ${org}/${project} ${key.id}`}`,
    };
  },
});
