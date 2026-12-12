/**
 * sentry project team remove
 *
 * Revoke a team's access to a project.
 */

import type { SentryContext } from "../../../context.js";
import {
  listProjectTeams,
  removeTeamFromProject,
} from "../../../lib/api-client.js";
import { sentry } from "../../../lib/app-identity.js";
import { ValidationError } from "../../../lib/errors.js";
import { CommandOutput } from "../../../lib/formatters/output.js";
import { logger } from "../../../lib/logger.js";
import {
  buildDeleteCommand,
  confirmByTyping,
  isConfirmationBypassed,
} from "../../../lib/mutate-command.js";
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

const log = logger.withTag("project.team.remove");

type RemoveFlags = {
  readonly yes: boolean;
  readonly force: boolean;
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

function formatTeamRemoved(result: ProjectTeamChangeOutput): string {
  const { team, project } = describeTeamChange(result);
  const summary = result.dryRun
    ? `Would remove team ${team}'s access to ${project}. (dry run)`
    : `Removed team ${team}'s access to ${project}.`;
  return formatTeamChange(summary, result);
}

export const removeCommand = buildDeleteCommand({
  docs: {
    brief: "Remove a team's access to a project",
    fullDescription:
      "Revoke a team's access to a project. Its members lose access unless " +
      "another of their teams has it.\n\n" +
      "Refuses to remove the project's last team, which would leave the " +
      "project without owners. Add another team first with " +
      "`sentry project team add`.\n\n" +
      "Requires an explicit target — auto-detection is disabled for safety.",
    examples: [
      {
        description: "Remove a team's access (prompts for confirmation)",
        run: "project team remove my-org/web frontend",
      },
      {
        description: "Remove without confirmation",
        run: "project team remove my-org/web frontend --yes",
      },
      {
        description: "Preview the change",
        run: "project team remove my-org/web frontend --dry-run",
      },
    ],
  },
  output: {
    human: formatTeamRemoved,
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
    flags: RemoveFlags,
    target: ProjectBoundTarget,
    teamSlug: string,
  ) {
    const { org, project } = await target.resolved;
    const fields = { org, project, team: teamSlug };

    const current = await listProjectTeams(org, project);
    if (!current.some((t) => t.slug === teamSlug)) {
      const slugs = current.map((t) => t.slug).join(", ") || "none";
      throw new ValidationError(
        `Team '${teamSlug}' has no access to ${org}/${project}. Teams with access: ${slugs}.`,
      );
    }
    if (current.length === 1) {
      throw new ValidationError(
        `'${teamSlug}' is the last team of ${org}/${project}. Add another team first: ` +
          sentry`project team add ${org}/${project} <team>`,
      );
    }

    if (flags["dry-run"]) {
      yield new CommandOutput(
        buildTeamChangeOutput(
          { ...fields, changed: false, dryRun: true },
          current,
        ),
      );
      return;
    }

    if (!isConfirmationBypassed(flags)) {
      const confirmed = await confirmByTyping(
        teamSlug,
        `Type '${teamSlug}' to remove its access to ${org}/${project}:`,
      );
      if (!confirmed) {
        log.info("Cancelled.");
        return;
      }
    }

    const teams = await removeTeamFromProject(org, project, teamSlug);
    yield new CommandOutput(
      buildTeamChangeOutput({ ...fields, changed: true }, teams),
    );
    return;
  },
});
