import { z } from "zod";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamCursor,
  ParamOrganizationSlug,
  ParamRegionUrl,
  ParamTeamSlug,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

export const findTeamMembersOutputSchema = z.object({
  teamSlug: z.string(),
  members: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      email: z.string(),
      actor: z.string(),
      teamRole: z.string().nullable(),
    }),
  ),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
});

export default defineTool({
  name: "find_team_members",
  title: "Find Team Members",
  skills: ["inspect", "triage", "project-management"],
  requiredScopes: ["team:read"],
  description:
    "List the members of a Sentry team. Returns each member's user ID, name, email, assignee actor, and team role. Pending invites are omitted. Project assignees: find_project_members.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    teamSlug: ParamTeamSlug,
    cursor: ParamCursor.nullable().default(null),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: findTeamMembersOutputSchema,
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const { organizationSlug, teamSlug } = params;

    setTargetTagsAndAttributes({ organizationSlug, teamSlug });

    const { members, nextCursor } = await apiService.listTeamMembers({
      organizationSlug,
      teamSlug,
      cursor: params.cursor ?? undefined,
    });

    return structuredResult({
      teamSlug,
      members: members.flatMap((member) =>
        member.user
          ? [
              {
                userId: String(member.user.id),
                name: member.name,
                email: member.email,
                actor: `user:${member.user.id}`,
                teamRole: member.teamRole ?? null,
              },
            ]
          : [],
      ),
      hasMore: nextCursor !== null,
      nextCursor,
    });
  },
});
