import { z } from "zod";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamInboxItemId,
  ParamOrganizationSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";

const actionSchema = z.enum(["mark_read", "mark_unread", "remove"]);

export default defineTool({
  name: "update_inbox_items",
  title: "Update Inbox Items",
  experimental: true,
  includeInSkillDefinitions: false,
  skills: ["triage"],
  requiredScopes: ["inbox:write"],
  description:
    "Mark items read or unread, or remove them from your personal Sentry Inbox. Removal hides them immediately and schedules deletion in one hour.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    itemIds: z
      .array(ParamInboxItemId)
      .min(1)
      .max(100)
      .nullable()
      .default(null)
      .describe("Item IDs from get_inbox."),
    all: z
      .boolean()
      .default(false)
      .describe(
        "Set only when the user asks to change every item. Omit itemIds.",
      ),
    action: actionSchema,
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
      .optional()
      .describe(
        "Selected items matched, including unchanged items. Omitted for removals.",
      ),
  }),
  async handler(
    { organizationSlug, regionUrl, itemIds, all, action },
    context,
  ) {
    if (all === Boolean(itemIds)) {
      throw new UserInputError("Pass either itemIds or all: true.");
    }
    const selection = all ? "all" : [...new Set(itemIds)];
    setTargetTagsAndAttributes({ organizationSlug });
    const api = apiServiceFromContext(context, {
      regionUrl: regionUrl ?? undefined,
    });
    const matchedCount = await api.updateInboxItems(
      organizationSlug,
      selection,
      action,
    );
    return structuredResult({
      action,
      selection,
      ...(matchedCount === undefined ? {} : { matchedCount }),
    });
  },
});
