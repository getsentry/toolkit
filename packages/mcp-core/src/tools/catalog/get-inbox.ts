import { z } from "zod";
import { ApiNotFoundError } from "../../api-client";
import {
  InboxEventSchema,
  InboxItemOutputSchema,
} from "../../api-client/schema";
import { UserInputError } from "../../errors";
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
const typeFilter = z.array(filterValue).min(1).nullable().default(null);
const recipientFilter = z
  .array(z.enum(["user", "team"]))
  .min(1)
  .nullable()
  .default(null);

export default defineTool({
  name: "get_inbox",
  title: "Get Inbox",
  experimental: true,
  includeInSkillDefinitions: false,
  skills: ["inspect"],
  requiredScopes: ["inbox:read"],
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
    subjectTypes: typeFilter.describe(
      "Match any listed subject type, e.g. issue or notebook (Seer investigation).",
    ),
    excludeSubjectTypes: typeFilter.describe(
      "Exclude items with any listed subject type.",
    ),
    subjectId: filterValue
      .nullable()
      .default(null)
      .describe("Subject ID. Requires exactly one entry in subjectTypes."),
    eventTypes: typeFilter.describe(
      "Match any listed event type, e.g. issue.user_assigned or notebook.completed.",
    ),
    excludeEventTypes: typeFilter.describe(
      "Exclude items containing any event of a listed type.",
    ),
    recipients: recipientFilter.describe(
      "Match events addressed to you (user) or your team (team). When combined with eventTypes, both filters must match the same event.",
    ),
    excludeRecipients: recipientFilter.describe(
      "Exclude items containing any event addressed to a listed recipient.",
    ),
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
  async handler(
    { organizationSlug, regionUrl, itemId, cursor, limit, ...filters },
    context,
  ) {
    setTargetTagsAndAttributes({ organizationSlug });
    const api = apiServiceFromContext(context, {
      regionUrl: regionUrl ?? undefined,
    });
    const page = { organizationSlug, cursor, limit };
    if (itemId) {
      if (Object.values(filters).some((value) => value !== null)) {
        throw new UserInputError(
          "Filters apply only to the Inbox list. Remove the filters or itemId.",
        );
      }
      try {
        const { events, nextCursor } = await api.listInboxItemEvents({
          ...page,
          itemId,
        });
        return structuredResult({ itemId, events, nextCursor });
      } catch (error) {
        if (!(error instanceof ApiNotFoundError)) throw error;
        throw new ApiNotFoundError(
          `Item ${itemId} is no longer in your Inbox, or Inbox is unavailable for '${organizationSlug}'. List active items with get_inbox.`,
          error.detail,
          error.responseBody,
        );
      }
    }
    if (filters.subjectId && filters.subjectTypes?.length !== 1) {
      throw new UserInputError(
        "subjectId requires exactly one entry in subjectTypes.",
      );
    }
    const { items, nextCursor } = await api.listFilteredInboxItems({
      ...page,
      ...filters,
    });
    return structuredResult({ items, nextCursor });
  },
});
