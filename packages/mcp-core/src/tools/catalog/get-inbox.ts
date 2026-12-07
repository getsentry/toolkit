import { z } from "zod";
import { InboxEventSchema, InboxItemOutputSchema } from "../../api-client/schema";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamCursor,
  ParamInboxItemId,
  ParamOrganizationSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";

const filterValue = z.string().trim().min(1);

export default defineTool({
  name: "get_inbox",
  title: "Get Inbox",
  experimental: true,
  includeInSkillDefinitions: false,
  skills: ["inspect"],
  requiredScopes: ["org:read"],
  description:
    "List your personal Sentry Inbox (assignments, mentions, PRs and Seer updates) or one item's events, newest first. Reading preserves read state.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    itemId: ParamInboxItemId.nullable()
      .default(null)
      .describe("List this item's history. Omit list filters."),
    isRead: z
      .boolean()
      .nullable()
      .default(null)
      .describe("Filter to read (true) or unread (false) items."),
    subjectType: filterValue
      .nullable()
      .default(null)
      .describe("Subject type, e.g. issue or notebook (Seer investigation)."),
    subjectId: filterValue
      .nullable()
      .default(null)
      .describe("Subject ID. Requires subjectType."),
    eventTypes: z
      .array(filterValue)
      .min(1)
      .nullable()
      .default(null)
      .describe(
        "Match any listed event type, e.g. issue.user_assigned or notebook.completed.",
      ),
    recipient: z
      .enum(["user", "team"])
      .nullable()
      .default(null)
      .describe("Filter by events addressed directly to you or to your team."),
    cursor: ParamCursor.trim().nullable().default(null),
    limit: z.number().int().min(1).max(100).default(25),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: z.object({
    items: z.array(InboxItemOutputSchema).optional(),
    itemId: z.string().optional(),
    events: z.array(InboxEventSchema).optional(),
    nextCursor: z.string().nullable(),
  }),
  async handler(params, context) {
    setTargetTagsAndAttributes({ organizationSlug: params.organizationSlug });
    const api = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    return structuredResult(await api.getInbox(params));
  },
});
