/**
 * sentry team create
 *
 * Create a team in an organization. Sentry adds the creator to it.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { createTeam } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ORG_TARGET } from "../../lib/completion-target.js";
import { ApiError, CliError } from "../../lib/errors.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { DRY_RUN_ALIASES, DRY_RUN_FLAG } from "../../lib/mutate-command.js";
import {
  type BoundPositional,
  boundPositional,
} from "../../lib/positional-parse.js";
import {
  ID_KINDS,
  type OrgNameInput,
  parseOrgNameInput,
} from "../../lib/id-arguments.js";
import { resolveOrgInput } from "../../lib/target-positional.js";
import { TeamCreateOutputSchema } from "../../generated/output-schemas/team.js";
import type { TeamCreateOutput } from "../../output-schemas/team.js";

const usageHint = () => sentry`team create [<org>/]<slug>`;

type CreateFlags = {
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

/** A team slug bound to the organization where it will be created. */
type TeamCreateTarget = BoundPositional<
  OrgNameInput,
  { readonly slug: string; readonly org: string }
>;

function formatTeamCreated(result: TeamCreateOutput): string {
  if (result.dryRun) {
    return renderMarkdown(
      `Would create team ${inlineCode(result.slug)} in **${text(result.orgSlug)}**. (dry run)`,
    );
  }
  const rows: [string, string][] = [
    ["Slug", inlineCode(result.slug)],
    ["Name", text(result.name)],
    ["ID", result.id ?? "—"],
  ];
  return renderMarkdown(
    `## Created team ${text(result.slug)} in ${text(result.orgSlug)}\n\n${mdKvTable(rows)}`,
  );
}

export const createCommand = buildCommand({
  docs: {
    brief: "Create a team",
    fullDescription:
      "Create a team in an organization. Sentry adds you to the new team.\n\n" +
      "The slug identifies the team in commands and in `#team` mentions, " +
      "and Sentry uses it as the team's name.",
    examples: [
      {
        description: "Create a team (auto-detect org)",
        run: "team create backend",
      },
      {
        description: "Create a team in a specific org",
        run: "team create my-org/backend",
      },
      {
        description: "Preview without creating",
        run: "team create my-org/backend --dry-run",
      },
    ],
  },
  output: {
    human: formatTeamCreated,
    schema: TeamCreateOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/slug",
          brief: "[<org>/]<slug> - Slug of the new team",
          parse: boundPositional(
            ORG_TARGET,
            (raw) => parseOrgNameInput(raw, ID_KINDS.newTeam, usageHint()),
            async ({ name: slug, ...input }, context: SentryContext) => {
              const { org } = await resolveOrgInput(
                input,
                context.cwd,
                usageHint(),
              );
              return { slug, org };
            },
          ),
        },
      ],
    },
    flags: {
      "dry-run": DRY_RUN_FLAG,
    },
    aliases: { ...DRY_RUN_ALIASES },
  },
  async *func(
    this: SentryContext,
    flags: CreateFlags,
    target: TeamCreateTarget,
  ) {
    const { slug, org } = await target.resolved;

    if (flags["dry-run"]) {
      yield new CommandOutput<TeamCreateOutput>({
        dryRun: true,
        orgSlug: org,
        slug,
        name: slug,
      });
      return { hint: "Dry run — no team was created." };
    }

    let team: Awaited<ReturnType<typeof createTeam>>;
    try {
      team = await createTeam(org, slug);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        throw new CliError(
          `A team with the slug '${slug}' already exists in ${org}.\n\n` +
            `List teams: ${sentry`team list ${org}/`}`,
        );
      }
      throw error;
    }

    yield new CommandOutput<TeamCreateOutput>({ ...team, orgSlug: org });
    return {
      hint: `Give it a project: ${sentry`team link ${team.slug} ${org}/<project>`}`,
    };
  },
});
