/**
 * sentry project team add
 *
 * Give a team access to a project.
 */

import type { SentryContext } from "../../../context.js";
import { addTeamToProject, listProjectTeams } from "../../../lib/api-client.js";
import { buildCommand } from "../../../lib/command.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { DRY_RUN_ALIASES, DRY_RUN_FLAG } from "../../../lib/mutate-command.js";
import {
  type ProjectBoundTarget,
  projectBoundTarget,
} from "../../../lib/target-positional.js";
import { ProjectTeamChangeOutputSchema } from "../../../generated/output-schemas/project.js";
import type { ProjectTeamChangeOutput } from "../../../output-schemas/project.js";
import {
  buildTeamChangeOutput,
  describeTeamChange,
  formatTeamChange,
  TEAM_POSITIONAL,
} from "./shared.js";

type AddFlags = {
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

function formatTeamAdded(result: ProjectTeamChangeOutput): string {
  const { team, project } = describeTeamChange(result);
  let summary = `Team ${team} already has access to ${project}.`;
  if (result.dryRun) {
    summary = `Would give team ${team} access to ${project}. (dry run)`;
  } else if (result.changed) {
    summary = `Gave team ${team} access to ${project}.`;
  }
  return formatTeamChange(summary, result);
}

export const addCommand = buildCommand({
  docs: {
    brief: "Give a team access to a project",
    fullDescription:
      "Give a team access to a project, so its members see the project and " +
      "can be assigned its issues. Does nothing if the team already has access.",
    examples: [
      {
        description: "Give a team access",
        run: "project team add my-org/web frontend",
      },
      {
        description: "Preview without changing access",
        run: "project team add my-org/web frontend --dry-run",
      },
    ],
  },
  output: {
    human: formatTeamAdded,
    schema: ProjectTeamChangeOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/project",
          brief: "<org>/<project> or <project> (search across orgs)",
          parse: projectBoundTarget,
        },
        TEAM_POSITIONAL,
      ],
    },
    flags: {
      "dry-run": DRY_RUN_FLAG,
    },
    aliases: { ...DRY_RUN_ALIASES },
  },
  async *func(
    this: SentryContext,
    flags: AddFlags,
    target: ProjectBoundTarget,
    teamSlug: string,
  ) {
    const { org, project } = await target.resolved;
    const fields = { org, project, team: teamSlug };

    const current = await listProjectTeams(org, project);
    if (current.some((t) => t.slug === teamSlug)) {
      yield new CommandOutput(
        buildTeamChangeOutput({ ...fields, changed: false }, current),
      );
      return;
    }

    if (flags["dry-run"]) {
      yield new CommandOutput(
        buildTeamChangeOutput(
          { ...fields, changed: false, dryRun: true },
          current,
        ),
      );
      return { hint: "Dry run — no access was changed." };
    }

    const teams = await addTeamToProject(org, project, teamSlug);
    yield new CommandOutput(
      buildTeamChangeOutput({ ...fields, changed: true }, teams),
    );
    return;
  },
});
