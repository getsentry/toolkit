/**
 * sentry project team add
 *
 * Give a team access to a project.
 */

import type { SentryContext } from "../../../context.js";
import { addTeamToProject } from "../../../lib/api-client.js";
import { buildCommand } from "../../../lib/command.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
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
  readonly json: boolean;
  readonly fields?: string[];
};

function formatTeamAdded(result: ProjectTeamChangeOutput): string {
  const { team, project } = describeTeamChange(result);
  return formatTeamChange(`Gave team ${team} access to ${project}.`, result);
}

export const addCommand = buildCommand({
  docs: {
    brief: "Give a team access to a project",
    fullDescription:
      "Give a team access to a project, so its members see the project and " +
      "can be assigned its issues. Adding a team that already has access " +
      "changes nothing.",
    examples: [
      {
        description: "Give a team access",
        run: "project team add my-org/web frontend",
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
  },
  async *func(
    this: SentryContext,
    _flags: AddFlags,
    target: ProjectBoundTarget,
    teamSlug: string,
  ) {
    const { org, project } = await target.resolved;
    const teams = await addTeamToProject(org, project, teamSlug);
    yield new CommandOutput(
      buildTeamChangeOutput({ org, project, team: teamSlug }, teams),
    );
  },
});
