import { z } from "zod";
import type { SentryApiService } from "../../api-client/index";
import { UserInputError } from "../../errors";

const MAX_MESSAGE_LENGTH = 120;
const MAX_DATA_LENGTH = 200;

export const issueBreadcrumbsOutputSchema = z.object({
  issueId: z.string(),
  eventId: z.string(),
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
            `Single line truncated after ${MAX_MESSAGE_LENGTH} characters by default, or the full untruncated message when breadcrumbIndex is specified.`,
          ),
        data: z
          .string()
          .nullable()
          .describe(
            `Compact JSON of the breadcrumb data truncated after ${MAX_DATA_LENGTH} characters by default, or full pretty-printed JSON when breadcrumbIndex is specified.`,
          ),
      }),
    )
    .describe("The trail of events leading up to the error, oldest first."),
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
 * When breadcrumbIndex is provided, returns only that single breadcrumb
 * with its full untruncated message and pretty-printed data.
 */
export async function fetchIssueBreadcrumbs(
  apiService: SentryApiService,
  organizationSlug: string,
  issueId: string,
  eventId = "latest",
  breadcrumbIndex?: number,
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
  const values = entryData?.values ?? [];

  if (breadcrumbIndex !== undefined) {
    if (values.length === 0) {
      throw new UserInputError(
        `Event ${event.id} has no breadcrumbs (requested breadcrumbIndex ${breadcrumbIndex}).`,
      );
    }
    if (
      !Number.isInteger(breadcrumbIndex) ||
      breadcrumbIndex < 0 ||
      breadcrumbIndex >= values.length
    ) {
      throw new UserInputError(
        `breadcrumbIndex ${breadcrumbIndex} is out of range. Event ${event.id} has ${values.length} breadcrumb(s) (valid indices: 0-${values.length - 1}).`,
      );
    }
    const selected = values[breadcrumbIndex];
    if (!selected) {
      throw new UserInputError(
        `breadcrumbIndex ${breadcrumbIndex} is out of range. Event ${event.id} has ${values.length} breadcrumb(s) (valid indices: 0-${values.length - 1}).`,
      );
    }
    return {
      issueId,
      eventId: event.id,
      breadcrumbs: [mapBreadcrumb(selected, true)],
    };
  }

  return {
    issueId,
    eventId: event.id,
    breadcrumbs: values.map((crumb) => mapBreadcrumb(crumb, false)),
  };
}

function mapBreadcrumb(crumb: BreadcrumbValue, full: boolean) {
  return {
    timestamp: formatTimestamp(crumb.timestamp),
    level: crumb.level ?? "info",
    category: crumb.category ?? null,
    type: crumb.type ?? null,
    message: crumb.message
      ? full
        ? crumb.message
        : cleanAndTruncate(crumb.message, MAX_MESSAGE_LENGTH)
      : null,
    data:
      crumb.data && Object.keys(crumb.data).length > 0
        ? full
          ? JSON.stringify(crumb.data, null, 2)
          : cleanAndTruncate(JSON.stringify(crumb.data), MAX_DATA_LENGTH)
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
