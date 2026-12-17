/**
 * Shared pieces of `sentry project team add` and `sentry project team remove`.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import { parseTeam } from "../../../lib/completion-target.js";
import { renderMarkdown } from "../../../lib/formatters/markdown.js";
import type { ProjectTeamChangeOutput } from "../../../output-schemas/project.js";
import type { SentryTeam } from "../../../types/index.js";

/** The `<team>` positional after the project target. */
export const TEAM_POSITIONAL = {
  placeholder: "team",
  brief: "Team slug or ID",
  parse: parseTeam,
} as const;

/** Build the JSON output from the project's teams. */
export function buildTeamChangeOutput(
  fields: Omit<ProjectTeamChangeOutput, "teams">,
  teams: readonly SentryTeam[],
): ProjectTeamChangeOutput {
  return {
    ...fields,
    teams: teams.map(({ id, slug, name }) => ({ id, slug, name })),
  };
}

/** The team and project of a change, as markdown. */
export function describeTeamChange(result: ProjectTeamChangeOutput): {
  team: string;
  project: string;
} {
  return {
    team: inlineCode(result.team),
    project: `**${text(`${result.org}/${result.project}`)}**`,
  };
}

/** Render a change's summary line and the teams with access afterwards. */
export function formatTeamChange(
  summary: string,
  result: ProjectTeamChangeOutput,
): string {
  const teams =
    result.teams.length > 0
      ? result.teams.map((t) => inlineCode(t.slug)).join(", ")
      : "none";
  return renderMarkdown(`${summary}\n\nTeams with access: ${teams}`);
}
