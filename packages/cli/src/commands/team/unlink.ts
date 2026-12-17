/**
 * sentry team unlink
 *
 * Revoke a team's access to a project.
 */

import type { SentryContext } from "../../context.js";
import {
  listProjectTeams,
  removeTeamFromProject,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { ValidationError } from "../../lib/errors.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import {
  buildDeleteCommand,
  confirmByTyping,
  isConfirmationBypassed,
} from "../../lib/mutate-command.js";
import type { ProjectBoundTarget } from "../../lib/target-positional.js";
import { TeamLinkOutputSchema } from "../../generated/output-schemas/team.js";
import type { TeamLinkOutput } from "../../output-schemas/team.js";
import {
  buildTeamChangeOutput,
  describeTeamChange,
  formatTeamChange,
  TEAM_PROJECT_POSITIONALS,
} from "./project-access.js";

const log = logger.withTag("team.unlink");

type UnlinkFlags = {
  readonly yes: boolean;
  readonly force: boolean;
  readonly "dry-run": boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

function formatTeamUnlinked(result: TeamLinkOutput): string {
  const { team, project } = describeTeamChange(result);
  const summary = result.dryRun
    ? `Would remove team ${team}'s access to ${project}. (dry run)`
    : `Removed team ${team}'s access to ${project}.`;
  return formatTeamChange(summary, result);
}

export const unlinkCommand = buildDeleteCommand({
  docs: {
    brief: "Remove a team's access to a project",
    fullDescription:
      "Revoke a team's access to a project. Its members lose access unless " +
      "another of their teams has it.\n\n" +
      "Refuses to remove the project's last team, which would leave the " +
      "project without owners. Add another team first with " +
      "`sentry team link`.\n\n" +
      "Requires an explicit target — auto-detection is disabled for safety.",
    examples: [
      {
        description: "Remove a team's access (prompts for confirmation)",
        run: "team unlink frontend my-org/web",
      },
      {
        description: "Remove without confirmation",
        run: "team unlink frontend my-org/web --yes",
      },
      {
        description: "Preview the change",
        run: "team unlink frontend my-org/web --dry-run",
      },
    ],
  },
  output: {
    human: formatTeamUnlinked,
    schema: TeamLinkOutputSchema,
  },
  parameters: {
    positional: TEAM_PROJECT_POSITIONALS,
  },
  async *func(
    this: SentryContext,
    flags: UnlinkFlags,
    teamSlug: string,
    target: ProjectBoundTarget,
  ) {
    const { org, project } = await target.resolved;
    const fields = { org, project, team: teamSlug };

    const current = await listProjectTeams(org, project);
    if (!current.some((t) => t.slug === teamSlug || t.id === teamSlug)) {
      const slugs = current.map((t) => t.slug).join(", ") || "none";
      throw new ValidationError(
        `Team '${teamSlug}' has no access to ${org}/${project}. Teams with access: ${slugs}.`,
      );
    }
    if (current.length === 1) {
      throw new ValidationError(
        `'${teamSlug}' is the last team of ${org}/${project}. Add another team first: ` +
          sentry`team link <team> ${org}/${project}`,
      );
    }

    if (flags["dry-run"]) {
      yield new CommandOutput(
        buildTeamChangeOutput({ ...fields, dryRun: true }, current),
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
    yield new CommandOutput(buildTeamChangeOutput(fields, teams));
    return;
  },
});
