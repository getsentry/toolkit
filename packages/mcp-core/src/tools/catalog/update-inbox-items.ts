import { z } from "zod";
import { UserInputError } from "../../errors";
import type { InboxFilters } from "../../api-client/types";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { withInboxErrors } from "../support/inbox";

const MAX_ITEM_IDS = 100;

const INBOX_ACTIONS = [
  "mark_read",
  "mark_unread",
  "archive",
  "unarchive",
] as const;

export const updateInboxItemsOutputSchema = z.object({
  organizationSlug: z.string(),
  action: z.enum(INBOX_ACTIONS),
  itemCount: z
    .number()
    .describe(
      "Items the action applied to, including items already in that state.",
    ),
  notes: z.array(z.string()),
});

export default defineTool({
  name: "update_inbox_items",
  title: "Update Inbox Items",
  skills: ["triage"],
  requiredScopes: ["inbox:write"],
  experimental: true,
  description:
    "Mark items in the user's Sentry inbox read or unread, archive them, or bring archived items back. Changes only the user's own inbox, not the issues or investigations.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    action: z
      .enum(INBOX_ACTIONS)
      .describe(
        "`archive` takes items out of the inbox until they get new activity; `unarchive` returns archived items to the inbox.",
      ),
    itemIds: z
      .array(
        z
          .string()
          .trim()
          .regex(/^\d+$/, "Inbox item IDs are numeric. Use find_inbox_items."),
      )
      .min(1)
      .max(MAX_ITEM_IDS)
      .nullable()
      .default(null)
      .describe("Inbox item IDs from find_inbox_items."),
    allItems: z
      .boolean()
      .default(false)
      .describe(
        "Mark every item in the inbox read instead of passing itemIds. Only with `mark_read`.",
      ),
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    // Marking read stamps the current time, so a repeat call is not a no-op.
    idempotentHint: false,
    openWorldHint: true,
  },
  outputSchema: updateInboxItemsOutputSchema,
  async handler(params, context: ServerContext) {
    const organizationSlug = params.organizationSlug;
    const itemIds = params.itemIds ? [...new Set(params.itemIds)] : null;

    // Sentry applies an unfiltered update to every item in the inbox, so a
    // call must name its items or opt in to all of them.
    if (params.allItems && itemIds) {
      throw new UserInputError("Pass itemIds or allItems, not both.");
    }
    if (!params.allItems && !itemIds) {
      throw new UserInputError(
        "Pass itemIds from find_inbox_items, or allItems: true to mark every item read.",
      );
    }
    if (params.allItems && params.action !== "mark_read") {
      throw new UserInputError(
        `allItems works only with mark_read. To ${params.action.replace("_", " ")} items, pass their itemIds from find_inbox_items.`,
      );
    }

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    setTargetTagsAndAttributes({ organizationSlug });

    const filters: InboxFilters = itemIds ? { itemIds } : {};
    const update =
      params.action === "mark_read" || params.action === "mark_unread"
        ? { isRead: params.action === "mark_read" }
        : { isArchived: params.action === "archive" };
    // Sentry unarchives only archived items and changes only unarchived
    // items otherwise, so the count says how many were in the expected set.
    const itemCount = await withInboxErrors(context, () =>
      apiService.updateInboxItems({ organizationSlug, filters, update }),
    );

    const unarchiving = params.action === "unarchive";
    if (itemIds && itemCount === 0) {
      throw new UserInputError(
        unarchiving
          ? "None of these items are archived. Use find_inbox_items with archived: true for archived item IDs."
          : "None of these items are in the inbox. Use find_inbox_items for current item IDs.",
      );
    }

    const notes: string[] = [];
    if (itemIds && itemCount < itemIds.length) {
      const missing = itemIds.length - itemCount;
      notes.push(
        `${missing} of the ${itemIds.length} items were not ${unarchiving ? "archived" : "in the inbox"}.`,
      );
    }
    if (params.action === "archive") {
      notes.push(
        "Archived items return to the inbox when they get new activity.",
      );
    }

    return structuredResult({
      organizationSlug,
      action: params.action,
      itemCount,
      notes,
    });
  },
});
