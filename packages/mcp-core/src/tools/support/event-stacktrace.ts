import { selectThread } from "@sentry/toolkit-core/event-threads";
import { z } from "zod";
import { ThreadsEntrySchema } from "../../api-client";
import type { SentryApiService, ThreadEntrySchema } from "../../api-client";
import type { Event } from "../../api-client/types";
import { findEventStacktrace } from "../../internal/formatting";
import {
  mapStructuredStacktrace,
  mapStructuredThread,
  mapStructuredThreadSummary,
  nonEmptyString,
  structuredStacktraceSchema,
  structuredThreadSchema,
  structuredThreadSummarySchema,
} from "./structured-stacktrace";

type Thread = z.infer<typeof ThreadEntrySchema>;

const SELECTOR_HINT =
  "Pass `thread` as a numeric thread id or exact thread name.";

export const eventStacktraceOutputSchema = z.object({
  organizationSlug: z.string(),
  issueId: z.string(),
  eventId: z.string(),
  platform: z
    .string()
    .nullable()
    .describe("The event platform, which sets how to read frames."),
  threadCount: z.number(),
  selection: z.object({
    status: z
      .enum(["selected", "not_found", "ambiguous", "no_threads"])
      .describe(
        "`selected` returns `thread`. Otherwise `thread` is null and `message` says why.",
      ),
    message: z
      .string()
      .nullable()
      .describe("Why no thread was selected; null when one was."),
  }),
  thread: structuredThreadSchema
    .nullable()
    .describe("The selected thread and its stacktrace."),
  availableThreads: z
    .array(structuredThreadSummarySchema)
    .nullable()
    .describe(
      "Every thread on the event, listed only when the `thread` selector matched none or several.",
    ),
  stacktrace: structuredStacktraceSchema
    .nullable()
    .describe(
      "The event-level stacktrace, when the event has no threads but has a stack outside them, as on a captured message.",
    ),
});

export type EventStacktracePayload = z.output<
  typeof eventStacktraceOutputSchema
>;

/**
 * Fetches an issue event and maps the selected thread stacktrace.
 */
export async function fetchEventStacktrace({
  apiService,
  organizationSlug,
  issueId,
  eventId,
  thread,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  issueId: string;
  eventId: string;
  thread?: string | number | undefined;
}): Promise<EventStacktracePayload> {
  const event = await apiService.getEventForIssue({
    organizationSlug,
    issueId,
    eventId,
  });

  const threads = getThreads(event);
  const base = {
    organizationSlug,
    issueId,
    eventId: event.id,
    platform: nonEmptyString(event.platform),
    threadCount: threads.length,
  };

  if (threads.length === 0) {
    const stacktrace = mapStructuredStacktrace(findEventStacktrace(event));
    return {
      ...base,
      selection: {
        status: "no_threads",
        message: stacktrace
          ? "This event has no threads; its event-level stacktrace is in `stacktrace`."
          : "No thread stacktraces were found for this event.",
      },
      thread: null,
      availableThreads: null,
      stacktrace,
    };
  }

  const selected = selectThread(threads, thread);

  if (selected.kind !== "selected") {
    return {
      ...base,
      selection: {
        status: selected.kind,
        message: `${selected.message} ${SELECTOR_HINT}`,
      },
      thread: null,
      availableThreads: threads.map(mapStructuredThreadSummary),
      stacktrace: null,
    };
  }

  return {
    ...base,
    selection: { status: "selected", message: null },
    thread: mapStructuredThread(selected.thread),
    availableThreads: null,
    stacktrace: null,
  };
}

function getThreads(event: Event): Thread[] {
  const threadsEntry = event.entries.find((entry) => entry.type === "threads");
  const result = ThreadsEntrySchema.safeParse(threadsEntry?.data);
  return result.success ? (result.data.values ?? []) : [];
}
