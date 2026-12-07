import { z } from "zod";
import type { SentryApiService } from "../../api-client/index";
import { getEventTimestamp } from "../../tools/support/issue-event-payload";

const MAX_MESSAGE_LENGTH = 120;
const MAX_DATA_LENGTH = 200;

export const issueBreadcrumbsOutputSchema = z.object({
  issueId: z.string(),
  eventId: z.string(),
  eventTimestamp: z
    .string()
    .nullable()
    .describe("The event timestamp in UTC, when available."),
  timingNote: z
    .string()
    .optional()
    .describe("Timing caveat when breadcrumbs were recorded after the event."),
  breadcrumbs: z
    .array(
      z.object({
        timestamp: z.string().nullable(),
        level: z.string(),
        category: z.string().nullable(),
        type: z.string().nullable(),
        message: z
          .string()
          .nullable()
          .describe(
            `Single line, truncated after ${MAX_MESSAGE_LENGTH} characters.`,
          ),
        data: z
          .string()
          .nullable()
          .describe(
            `Compact JSON of the breadcrumb data, truncated after ${MAX_DATA_LENGTH} characters.`,
          ),
      }),
    )
    .describe("Breadcrumbs in the order recorded by the event."),
});

type BreadcrumbValue = {
  timestamp?: string | null;
  type?: string | null;
  category?: string | null;
  level?: string | null;
  message?: string | null;
  data?: Record<string, unknown> | null;
};

/**
 * Fetches breadcrumbs from an issue event.
 * Defaults to the latest event when eventId is omitted.
 */
export async function fetchIssueBreadcrumbs(
  apiService: SentryApiService,
  organizationSlug: string,
  issueId: string,
  eventId = "latest",
): Promise<z.infer<typeof issueBreadcrumbsOutputSchema>> {
  const event = await apiService.getEventForIssue({
    organizationSlug,
    issueId,
    eventId,
  });

  const breadcrumbEntry = event.entries.find((e) => e.type === "breadcrumbs");
  const entryData = breadcrumbEntry?.data as
    | { values?: BreadcrumbValue[] }
    | undefined;

  const eventTime = getEventTimestamp(event);
  const breadcrumbs = (entryData?.values ?? []).map(mapBreadcrumb);
  const lateCount = eventTime
    ? breadcrumbs.filter(
        ({ timestamp }) =>
          timestamp !== null && Date.parse(timestamp) > eventTime.getTime(),
      ).length
    : 0;
  return {
    issueId,
    eventId: event.id,
    eventTimestamp: eventTime?.toISOString() ?? null,
    ...(lateCount > 0 && {
      timingNote: `${lateCount} ${lateCount === 1 ? "breadcrumb has" : "breadcrumbs have"} a timestamp after the event. The trail may include activity that happened later.`,
    }),
    breadcrumbs,
  };
}

function mapBreadcrumb(crumb: BreadcrumbValue) {
  return {
    timestamp: formatTimestamp(crumb.timestamp),
    level: crumb.level ?? "info",
    category: crumb.category ?? null,
    type: crumb.type ?? null,
    message: crumb.message
      ? cleanAndTruncate(crumb.message, MAX_MESSAGE_LENGTH)
      : null,
    data:
      crumb.data && Object.keys(crumb.data).length > 0
        ? cleanAndTruncate(JSON.stringify(crumb.data), MAX_DATA_LENGTH)
        : null,
  };
}

function formatTimestamp(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

/**
 * Strips newlines and truncates a string to maxLen characters.
 */
function cleanAndTruncate(str: string, maxLen: number): string {
  const clean = str.replace(/[\r\n]+/g, " ");
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}...`;
}
