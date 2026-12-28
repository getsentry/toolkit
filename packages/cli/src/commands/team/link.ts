/**
 * sentry team link
 *
 * Give a team access to a project.
 */

import type { SentryContext } from "../../context.js";
import { addTeamToProject } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import type { ProjectBoundTarget } from "../../lib/target-positional.js";
import { TeamLinkOutputSchema } from "../../generated/output-schemas/team.js";
import type { TeamLinkOutput } from "../../output-schemas/team.js";
import {
  buildTeamChangeOutput,
  describeTeamChange,
  formatTeamChange,
  TEAM_PROJECT_POSITIONALS,
} from "./project-access.js";

type LinkFlags = {
  readonly json: boolean;
  readonly fields?: string[];
};

function formatTeamLinked(result: TeamLinkOutput): string {
  const { team, project } = describeTeamChange(result);
  return formatTeamChange(`Gave team ${team} access to ${project}.`, result);
}

export const linkCommand = buildCommand({
  docs: {
    brief: "Give a team access to a project",
    fullDescription:
      "Give a team access to a project, so its members see the project and " +
      "can be assigned its issues. Linking a team that already has access " +
      "changes nothing.",
    examples: [
      {
        description: "Give a team access",
        run: "team link frontend my-org/web",
      },
    ],
  },
  output: {
    human: formatTeamLinked,
    schema: TeamLinkOutputSchema,
  },
  parameters: {
    positional: TEAM_PROJECT_POSITIONALS,
  },
  async *func(
    this: SentryContext,
    _flags: LinkFlags,
    teamSlug: string,
    target: ProjectBoundTarget,
  ) {
    const { org, project } = await target.resolved;
    const teams = await addTeamToProject(org, project, teamSlug);
    yield new CommandOutput(
      buildTeamChangeOutput({ org, project, team: teamSlug }, teams),
    );
  },
});
