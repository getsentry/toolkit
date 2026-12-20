/**
 * Shared pieces of `sentry team link` and `sentry team unlink`.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import { parseTeam } from "../../lib/completion-target.js";
import { renderMarkdown } from "../../lib/formatters/markdown.js";
import type { TeamLinkOutput } from "../../output-schemas/team.js";
import { projectBoundTarget } from "../../lib/target-positional.js";
import type { SentryTeam } from "../../types/index.js";

/** The `<team> <org>/<project>` positionals of both commands. */
export const TEAM_PROJECT_POSITIONALS = {
  kind: "tuple",
  parameters: [
    { placeholder: "team", brief: "Team slug or ID", parse: parseTeam },
    {
      placeholder: "org/project",
      brief: "<org>/<project> or <project> (search across orgs)",
      parse: projectBoundTarget,
    },
  ],
} as const;

/** Build the JSON output from the project's teams. */
export function buildTeamChangeOutput(
  fields: Omit<TeamLinkOutput, "teams">,
  teams: readonly SentryTeam[],
): TeamLinkOutput {
  return {
    ...fields,
    teams: teams.map(({ id, slug, name }) => ({ id, slug, name })),
  };
}

/** The team and project of a change, as markdown. */
export function describeTeamChange(result: TeamLinkOutput): {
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
  result: TeamLinkOutput,
): string {
  const teams =
    result.teams.length > 0
      ? result.teams.map((t) => inlineCode(t.slug)).join(", ")
      : "none";
  return renderMarkdown(`${summary}\n\nTeams with access: ${teams}`);
}
