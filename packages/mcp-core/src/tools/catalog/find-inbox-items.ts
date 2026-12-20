import { z } from "zod";
import type { InboxFilters, InboxItem } from "../../api-client/types";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  buildSuggestedToolAction,
  suggestedToolActionSchema,
} from "../../internal/tool-helpers/suggested-actions";
import {
  ParamCursor,
  ParamOrganizationSlug,
  ParamRegionUrl,
} from "../../schema";
import { logWarn } from "../../telem/logging";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import {
  eventTypesForReasons,
  INBOX_REASON_NAMES,
  INBOX_SUBJECT_NAMES,
  inboxSubjectTypeLabel,
  reasonForEventType,
  subjectTypeForName,
  withInboxErrors,
} from "../support/inbox";

const inboxItemOutputSchema = z.object({
  itemId: z.string(),
  type: z.string().describe("What the item is about, such as `issue`."),
  title: z.string(),
  issueId: z
    .string()
    .nullable()
    .describe("The issue short ID. Null when the item is not an issue."),
  projectSlug: z.string().nullable(),
  summary: z.string().describe("The latest activity on the item."),
  reasons: z.array(z.string()),
  prUrls: z.array(z.string()),
  isUnread: z.boolean(),
  unreadEventCount: z.number(),
  eventCount: z.number(),
  lastActivityAt: z.string(),
  url: z.string(),
});

export const findInboxItemsOutputSchema = z.object({
  organizationSlug: z.string(),
  unreadCount: z
    .number()
    .nullable()
    .describe(
      "Unread items on every page that match the other filters, or null when Sentry could not count them.",
    ),
  items: z.array(inboxItemOutputSchema),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
  suggestedActions: z.array(suggestedToolActionSchema),
});

type InboxItemOutput = z.infer<typeof inboxItemOutputSchema>;

function readPrUrls(data: Record<string, unknown>): string[] {
  const prUrls = data["prUrls"];
  return Array.isArray(prUrls)
    ? prUrls.filter((url): url is string => typeof url === "string")
    : [];
}

function mapInboxItem(item: InboxItem): InboxItemOutput {
  const isIssue = item.subject.type === "issue";
  return {
    itemId: item.id,
    type: inboxSubjectTypeLabel(item.subject.type),
    title: item.subject.title,
    issueId: isIssue ? (item.subject.metadata.shortId ?? null) : null,
    projectSlug: isIssue ? (item.subject.metadata.project?.slug ?? null) : null,
    summary: item.subtitle,
    reasons: [...new Set(item.eventTypes.map(reasonForEventType))],
    prUrls: readPrUrls(item.latestEvent.data),
    isUnread: item.isUnread,
    unreadEventCount: item.unreadEventCount,
    eventCount: item.eventCount,
    lastActivityAt: item.lastActivityAt,
    url: item.url,
  };
}

export default defineTool({
  name: "find_inbox_items",
  title: "Find Inbox Items",
  skills: ["inspect", "triage"],
  requiredScopes: ["inbox:read"],
  experimental: true,
  description:
    "List the user's Sentry inbox: issues and investigations where they or their team were assigned or mentioned, a Seer pull request is ready for review, or an investigation finished. Returns each item's title, issue short ID, latest activity, and read state. Start here when asked what needs attention or what to work on next in Sentry.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    readState: z
      .enum(["unread", "read", "all"])
      .default("unread")
      .describe(
        "Which items to list by read state. Listing does not mark items read.",
      ),
    archived: z
      .boolean()
      .default(false)
      .describe("List archived items instead of the inbox."),
    subjectType: z
      .enum(INBOX_SUBJECT_NAMES)
      .nullable()
      .default(null)
      .describe("Only items of this type."),
    reasons: z
      .array(z.enum(INBOX_REASON_NAMES))
      .min(1)
      .nullable()
      .default(null)
      .describe("Only items with activity for one of these reasons."),
    recipient: z
      .enum(["me", "my_teams"])
      .nullable()
      .default(null)
      .describe(
        "`me`: activity addressed to the user. `my_teams`: activity addressed to one of their teams, such as a team assignment. With reasons, one event must match both.",
      ),
    limit: z
      .number()
      .int()
      .positive()
      .max(100)
      .describe("Maximum number of items to return.")
      .default(25),
    cursor: ParamCursor.nullable().default(null),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: findInboxItemsOutputSchema,
  async handler(params, context: ServerContext) {
    const organizationSlug = params.organizationSlug;
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    setTargetTagsAndAttributes({ organizationSlug });

    const filters: InboxFilters = {
      subjectTypes: params.subjectType
        ? [subjectTypeForName(params.subjectType)]
        : undefined,
      eventTypes: params.reasons
        ? eventTypesForReasons(params.reasons)
        : undefined,
      recipients: params.recipient
        ? [params.recipient === "me" ? "user" : "team"]
        : undefined,
      isArchived: params.archived || undefined,
    };

    const { items, nextCursor } = await withInboxErrors(context, () =>
      apiService.listInboxItems({
        organizationSlug,
        filters: {
          ...filters,
          isRead:
            params.readState === "all"
              ? undefined
              : params.readState === "read",
        },
        limit: params.limit,
        cursor: params.cursor ?? undefined,
      }),
    );

    // The count is a header for the list, so a failure leaves it null rather
    // than failing the items that already loaded.
    const unreadCount = await apiService
      .countInboxItems({
        organizationSlug,
        filters: { ...filters, isRead: false },
      })
      .catch((error: unknown) => {
        logWarn(error, {
          loggerScope: ["tools", "find-inbox-items", "unread-count"],
        });
        return null;
      });

    const mapped = items.map(mapInboxItem);
    // One follow-up, like search_issues: the first unread issue.
    const issueId = mapped.find(
      (item) => item.isUnread && item.issueId,
    )?.issueId;
    const suggestedAction = issueId
      ? buildSuggestedToolAction({
          toolName: "get_sentry_resource",
          arguments: {
            organizationSlug,
            resourceType: "issue",
            resourceId: issueId,
          },
          reason: "Inspect the first unread inbox issue.",
          experimentalMode: context.experimentalMode ?? false,
          availableToolNames: context.availableToolNames,
          directToolNames: context.directToolNames,
        })
      : null;

    return structuredResult({
      organizationSlug,
      unreadCount,
      items: mapped,
      hasMore: nextCursor !== null,
      nextCursor,
      suggestedActions: suggestedAction ? [suggestedAction] : [],
    });
  },
});
