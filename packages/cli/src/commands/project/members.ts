/**
 * sentry project members
 *
 * List the users and teams that can be assigned a project's issues.
 */

import { tableCell, text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { listProjectMembers, listProjectTeams } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import { parseText } from "../../lib/completion-target.js";
import { renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { type Column, formatTable } from "../../lib/formatters/table.js";
import { buildListLimitFlag } from "../../lib/list-command.js";
import {
  type ProjectBoundTarget,
  projectBoundTarget,
} from "../../lib/target-positional.js";
import { ProjectMembersOutputSchema } from "../../generated/output-schemas/project.js";
import type { ProjectMembersOutput } from "../../output-schemas/project.js";

/** Members listed by default, as many as the MCP tool returns. */
const DEFAULT_MEMBER_LIMIT = 100;

type MembersFlags = {
  readonly query?: string;
  readonly limit: number;
  readonly json: boolean;
  readonly fields?: string[];
};

type Member = ProjectMembersOutput["members"][number];
type Team = ProjectMembersOutput["teams"][number];

const MEMBER_COLUMNS: Column<Member>[] = [
  { header: "NAME", value: (m) => tableCell(m.name) },
  { header: "EMAIL", value: (m) => tableCell(m.email) },
  { header: "ROLE", value: (m) => m.role },
  { header: "ASSIGNEE", value: (m) => m.actor },
];

const TEAM_COLUMNS: Column<Team>[] = [
  { header: "SLUG", value: (t) => t.slug },
  { header: "NAME", value: (t) => tableCell(t.name) },
  { header: "ASSIGNEE", value: (t) => t.actor },
];

/** Case-insensitive substring match of `query` against any of `values`. */
function matches(query: string | undefined, ...values: string[]): boolean {
  if (!query) {
    return true;
  }
  const needle = query.toLowerCase();
  return values.some((value) => value.toLowerCase().includes(needle));
}

function formatProjectMembers(result: ProjectMembersOutput): string {
  const title = `${result.org}/${result.project}`;
  const parts: string[] = [];
  parts.push(renderMarkdown(`## Members of ${text(title)}`));
  parts.push(
    result.members.length > 0
      ? formatTable(result.members, MEMBER_COLUMNS)
      : "No members match.",
  );
  if (result.omittedMembers > 0) {
    parts.push(
      `${result.omittedMembers} more member(s) not shown. Raise --limit or narrow --query.`,
    );
  }
  parts.push(renderMarkdown(`## Teams with access to ${text(title)}`));
  parts.push(
    result.teams.length > 0
      ? formatTable(result.teams, TEAM_COLUMNS)
      : "No teams match.",
  );
  return parts.join("\n\n");
}

export const membersCommand = buildCommand({
  docs: {
    brief: "List the users and teams that can be assigned a project's issues",
    fullDescription:
      "List the members of the teams with access to a project, and those " +
      "teams. Use it to find who can be assigned the project's issues, such " +
      "as a person's user ID from their email.\n\n" +
      "The ASSIGNEE column (`actor` in JSON) is the value Sentry takes as an " +
      "issue's assignee: `user:<id>` or `team:<id>`. Pending invites are " +
      "left out, since they can't be assigned issues.",
    examples: [
      {
        description: "List a project's members and teams",
        run: "project members my-org/web",
      },
      {
        description: "Find a member by name or email",
        run: "project members my-org/web --query jane@example.com",
      },
      {
        description: "Output as JSON",
        run: "project members my-org/web --json",
      },
    ],
  },
  output: {
    human: formatProjectMembers,
    schema: ProjectMembersOutputSchema,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/project",
          brief: "<org>/<project> or <project> (search across orgs)",
          parse: projectBoundTarget,
          optional: true,
        },
      ],
    },
    flags: {
      query: {
        kind: "parsed",
        parse: parseText,
        brief:
          "Case-insensitive text to match against member names and emails, and team slugs and names",
        optional: true,
      },
      limit: buildListLimitFlag("members", String(DEFAULT_MEMBER_LIMIT)),
    },
    aliases: { q: "query", n: "limit" },
  },
  async *func(
    this: SentryContext,
    flags: MembersFlags,
    target: ProjectBoundTarget,
  ) {
    const { org, project } = await target.resolved;
    const query = flags.query?.trim() || undefined;

    const [projectMembers, projectTeams] = await Promise.all([
      listProjectMembers(org, project),
      listProjectTeams(org, project),
    ]);

    const members: Member[] = projectMembers.flatMap((member) =>
      // Pending invites have no user (the spec says otherwise) and can't be
      // assigned issues.
      member.user && matches(query, member.name, member.email)
        ? [
            {
              userId: member.user.id,
              name: member.name,
              email: member.email,
              role: member.orgRole,
              actor: `user:${member.user.id}`,
            },
          ]
        : [],
    );
    const teams: Team[] = projectTeams
      .filter((team) => matches(query, team.slug, team.name))
      .map(({ id, slug, name }) => ({ id, slug, name, actor: `team:${id}` }));

    yield new CommandOutput<ProjectMembersOutput>({
      org,
      project,
      members: members.slice(0, flags.limit),
      omittedMembers: Math.max(0, members.length - flags.limit),
      teams,
    });
  },
});
