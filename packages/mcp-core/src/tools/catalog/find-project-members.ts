import { z } from "zod";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

const MEMBER_LIMIT = 100;

export const findProjectMembersOutputSchema = z.object({
  members: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      email: z.string(),
      actor: z.string(),
    }),
  ),
  omittedMembers: z.number(),
  teams: z.array(
    z.object({
      id: z.string(),
      slug: z.string(),
      actor: z.string(),
    }),
  ),
});

function matches(query: string | null, ...values: string[]): boolean {
  if (!query) {
    return true;
  }
  const needle = query.toLowerCase();
  return values.some((value) => value.toLowerCase().includes(needle));
}

export default defineTool({
  name: "find_project_members",
  title: "Find Project Members",
  skills: ["inspect", "triage"],
  requiredScopes: ["project:read"],
  description:
    "List the users and teams that can be assigned issues in a Sentry project, such as to look up a person's user ID by email. Returns each member's user ID, name, email, and assignee actor, and each team with access to the project.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlug,
    query: z
      .string()
      .trim()
      .min(1)
      .nullable()
      .default(null)
      .describe(
        "Case-insensitive text to match against a member's name or email, or a team's slug or name.",
      ),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: findProjectMembersOutputSchema,
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const { organizationSlug, projectSlug, query } = params;

    setTargetTagsAndAttributes(params);

    const [projectMembers, projectTeams] = await Promise.all([
      apiService.listProjectMembers({ organizationSlug, projectSlug }),
      apiService.listProjectTeams({ organizationSlug, projectSlug }),
    ]);

    // Pending invites have no user yet, so they cannot be assigned.
    const members = projectMembers.flatMap((member) =>
      member.user && matches(query, member.name, member.email)
        ? [
            {
              userId: String(member.user.id),
              name: member.name,
              email: member.email,
              actor: `user:${member.user.id}`,
            },
          ]
        : [],
    );

    return structuredResult({
      members: members.slice(0, MEMBER_LIMIT),
      omittedMembers: Math.max(0, members.length - MEMBER_LIMIT),
      teams: projectTeams
        .filter((team) => matches(query, team.slug, team.name))
        .map((team) => ({
          id: String(team.id),
          slug: team.slug,
          actor: `team:${team.id}`,
        })),
    });
  },
});
