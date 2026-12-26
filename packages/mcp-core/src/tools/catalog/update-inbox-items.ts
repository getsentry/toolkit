import { z } from "zod";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamInboxItemId,
  ParamOrganizationSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import { withInboxErrors } from "../support/inbox";

const actionSchema = z.enum([
  "mark_read",
  "mark_unread",
  "archive",
  "unarchive",
]);

/**
 * Sentry updates every item when the PUT names no IDs, so the input must pick
 * IDs or the whole Inbox on purpose.
 */
function validateSelection({
  itemIds,
  all,
}: Readonly<Record<string, unknown>>) {
  return (all === true) === (itemIds != null)
    ? "Pass either itemIds or all: true."
    : undefined;
}

function selectedItems(
  itemIds: string[] | null,
  all: boolean,
): [string, ...string[]] | "all" {
  if (all) return "all";
  const [first, ...rest] = new Set(itemIds);
  // Unreachable: validateSelection requires itemIds here, and the schema requires one.
  if (first === undefined)
    throw new Error("update_inbox_items got no itemIds.");
  return [first, ...rest];
}

export default defineTool({
  name: "update_inbox_items",
  title: "Update Inbox Items",
  experimental: true,
  includeInAccessDefinitions: false,
  access: ["triage"],
  requiredScopes: ["inbox:write"],
  description:
    "Mark personal Sentry Inbox items read or unread, archive them, or unarchive them. Read-state changes apply to items in the Inbox, not the archive. Archiving preserves read state and history. New activity returns the item to your Inbox.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    itemIds: z
      .array(ParamInboxItemId)
      .min(1)
      .max(100)
      .nullable()
      .default(null)
      .describe(
        'Item IDs from find_inbox_items. For unarchive, list with archived: true and readState: "all".',
      ),
    all: z
      .boolean()
      .default(false)
      .describe(
        "Omit itemIds. Use only on explicit request. Unarchive restores every archived item, including earlier archives. Other actions affect every active item. The opposite action can't reverse it exactly; prefer itemIds.",
      ),
    action: actionSchema,
  },
  validateRawInput: validateSelection,
  undo: {
    actions: {
      mark_read: "mark_unread",
      mark_unread: "mark_read",
      archive: "unarchive",
      unarchive: "archive",
    },
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  outputSchema: z.object({
    action: actionSchema,
    selection: z.union([z.literal("all"), z.array(z.string())]),
    matchedCount: z
      .number()
      .describe("Selected items matched, including unchanged items."),
  }),
  async handler(
    { organizationSlug, regionUrl, itemIds, all, action },
    context,
  ) {
    const selection = selectedItems(itemIds, all);
    setTargetTagsAndAttributes({ organizationSlug });
    const api = apiServiceFromContext(context, {
      regionUrl: regionUrl ?? undefined,
    });
    const matchedCount = await withInboxErrors(context, () =>
      api.updateInboxItems(organizationSlug, selection, action),
    );
    return structuredResult({ action, selection, matchedCount });
  },
});
