/**
 * Output schemas of the `sentry event` commands, and of `sentry issue events`.
 */

import {
  vEventAttachmentDetailsResponse,
  vGroupEventsResponseDict,
  vIssueEventDetailsResponse,
  vListOrganizationEventsDroppedResponse,
} from "@sentry/api/valibot";
import {
  array,
  boolean,
  description,
  type InferOutput,
  literal,
  looseObject,
  nullable,
  number,
  object,
  optional,
  partial,
  pipe,
  record,
  string,
  union,
  unknown,
  url,
} from "valibot";

/** Fields `event view` adds to each attachment of the event. */
export const EventViewAttachmentFields = object({
  download: pipe(
    string(),
    url(),
    description("Absolute authenticated API URL for the attachment bytes"),
  ),
});

/** An event attachment in `event view` and `event attachment list`. */
export const EventViewAttachmentSchema = looseObject({
  ...vEventAttachmentDetailsResponse.entries,
  ...EventViewAttachmentFields.entries,
});

/** A stack frame, in the shape the MCP stack trace tools also return. */
const EventViewFrameSchema = object({
  filename: optional(string()),
  absPath: pipe(
    optional(string()),
    description("Present only when it differs from filename"),
  ),
  module: optional(string()),
  package: optional(string()),
  function: optional(string()),
  lineNo: optional(number()),
  colNo: optional(number()),
  inApp: pipe(
    optional(literal(true)),
    description("Present on application frames"),
  ),
  contextLine: pipe(
    optional(string()),
    description("The source line at lineNo"),
  ),
  preContext: pipe(
    optional(array(string())),
    description(
      "Up to 3 source lines before lineNo, on the most relevant frame only",
    ),
  ),
  postContext: pipe(
    optional(array(string())),
    description(
      "Up to 3 source lines after lineNo, on the most relevant frame only",
    ),
  ),
  vars: pipe(
    optional(record(string(), unknown())),
    description(
      "Local variables, on the most relevant frame only; values over 200 characters of JSON are cut to a string",
    ),
  ),
});

const EventViewStacktraceSchema = object({
  frames: pipe(
    array(EventViewFrameSchema),
    description(
      "Most recent call last; the most relevant frame is the last in-app frame",
    ),
  ),
  framesOmitted: pipe(
    nullable(number()),
    description("Frames Sentry left out of the stack trace"),
  ),
});

const EventViewThreadSchema = object({
  id: pipe(nullable(union([number(), string()])), description("Thread ID")),
  name: pipe(nullable(string()), description("Thread name")),
  state: pipe(
    nullable(string()),
    description("Thread state, such as RUNNABLE"),
  ),
  crashed: pipe(boolean(), description("Whether the thread crashed")),
  current: pipe(
    boolean(),
    description("Whether the thread was current when the event was captured"),
  ),
  frameCount: pipe(number(), description("Frames in the thread's stack trace")),
  stacktrace: pipe(
    nullable(EventViewStacktraceSchema),
    description("The thread's stack trace, or null when it has none"),
  ),
});

/** What `event attachment download` downloaded, and where it wrote it. */
export const EventAttachmentDownloadSchema = looseObject({
  ...EventViewAttachmentSchema.entries,
  output: pipe(
    string(),
    description("Local path the attachment was written to"),
  ),
});

/** An attachment `event attachment view` showed, with its text if it has some. */
export const EventAttachmentViewSchema = looseObject({
  ...EventViewAttachmentSchema.entries,
  content: pipe(
    nullable(string()),
    description(
      "The attachment's text, when it is UTF-8 text; null for images and other binary files",
    ),
  ),
});

/**
 * Fields `event view` adds to the event in its JSON output. The command's
 * data type (`SingleEventViewData`) is derived from them.
 */
export const EventViewOutputFields = object({
  trace: pipe(
    nullable(
      object({
        traceId: pipe(string(), description("Trace ID")),
        spans: pipe(array(unknown()), description("Span tree data")),
      }),
    ),
    description("Trace context, or null when unavailable"),
  ),
  attachments: pipe(
    array(EventViewAttachmentSchema),
    description(
      "Event attachments; each includes metadata and an absolute authenticated download URL",
    ),
  ),
  threads: pipe(
    array(EventViewThreadSchema),
    description(
      "Sentry's default thread (the crashed thread, else the first with a stack trace), the --thread match, or every thread with --thread @all; empty when the event has no threads",
    ),
  ),
  stacktrace: pipe(
    nullable(EventViewStacktraceSchema),
    description(
      "The event-level stack trace, when the event has no threads but has one, as on a captured message",
    ),
  ),
  suspectCommit: optional(
    pipe(
      nullable(
        object({
          id: pipe(string(), description("Commit SHA")),
          message: nullable(string()),
          author: nullable(string()),
          suspectCommitType: pipe(
            nullable(string()),
            description("How Sentry matched the commit"),
          ),
        }),
      ),
      description(
        "Commit Sentry suspects caused the event. Fetched only when --fields names it",
      ),
    ),
  ),
  codeLocation: optional(
    pipe(
      nullable(
        object({
          repository: nullable(string()),
          path: nullable(string()),
          line: nullable(number()),
          url: pipe(string(), description("Link to the source file")),
        }),
      ),
      description(
        "Repository file of the event's most relevant in-app frame, from the project's code mappings. Fetched only when --fields names it",
      ),
    ),
  ),
  agentConversations: optional(
    pipe(
      array(
        object({
          conversationId: string(),
          spanId: nullable(string()),
        }),
      ),
      description(
        "AI agent conversations in the event's trace. Fetched only when --fields names it",
      ),
    ),
  ),
});

/**
 * Documentation schema for the flattened `event view` JSON output.
 *
 * Event API fields remain optional because responses vary by event type. The
 * CLI adds {@link EventViewOutputFields}, its optional context fields only when
 * --fields names them; multi-event output is an array of this shape.
 */
export const EventViewOutputSchema = pipe(
  looseObject({
    ...partial(vIssueEventDetailsResponse).entries,
    eventID: pipe(string(), description("UUID-format event ID")),
    // Overrides the API description, which is about the server's `?llmFormat`
    // mixin. The CLI never requests that format.
    formatted: optional(
      pipe(
        vIssueEventDetailsResponse.entries.formatted.wrapped,
        description(
          "Event rendered as Markdown, XML, or JSON; only returned for API requests with llmFormat",
        ),
      ),
    ),
    ...EventViewOutputFields.entries,
  }),
  description("Event view output"),
);

/**
 * Valibot schema for {@link IssueEvent} — used for `--fields` documentation in `--help`.
 *
 * Derived from the auto-generated `vGroupEventsResponseDict` element schema.
 * All generated fields are widened to optional via `.partial()`, then the core
 * identifiers (id, event.type, eventID) are re-required via `.extend()`.
 */
const _IssueEventElement = vGroupEventsResponseDict.item;
export const IssueEventSchema = pipe(
  looseObject({
    ...partial(_IssueEventElement).entries,
    id: pipe(string(), description("Internal event ID")),
    "event.type": pipe(
      string(),
      description("Event type (error, default, transaction)"),
    ),
    eventID: pipe(string(), description("UUID-format event ID")),
  }),
  description("Issue event (list endpoint)"),
);

const _DroppedEventsBucket =
  vListOrganizationEventsDroppedResponse.entries.droppedEvents.item.entries;

/**
 * One (outcome, reason) slice of event volume in `event analytics`: the
 * accepted total or one kind of drop. One JSON row each.
 */
export const EventOutcomeRowSchema = pipe(
  object({
    outcome: pipe(
      _DroppedEventsBucket.outcome,
      description(
        "Outcome code: accepted, or a drop such as rate_limited or filtered",
      ),
    ),
    label: pipe(string(), description("Human-readable outcome label")),
    reason: pipe(
      _DroppedEventsBucket.reason,
      description(
        "Reason within the outcome (e.g. spike_protection); accepted for accepted volume",
      ),
    ),
    category: pipe(
      _DroppedEventsBucket.category,
      description("Data category (e.g. error, span)"),
    ),
    events: pipe(number(), description("Events in this slice")),
    share: pipe(
      number(),
      description("Fraction of total volume (0-1), not a percentage string"),
    ),
    tags: pipe(
      _DroppedEventsBucket.tags,
      description(
        "Drop classification: intentional or unintentional; empty for accepted",
      ),
    ),
    series: optional(
      pipe(
        array(
          object({
            start: _DroppedEventsBucket.start,
            end: _DroppedEventsBucket.end,
            count: pipe(number(), description("Events in the bucket")),
          }),
        ),
        description(
          "With --time-series: the slice's events per bucket over the whole range, oldest first; 0 when none",
        ),
      ),
    ),
  }),
  description("An event-outcome row: one outcome/reason slice"),
);

export type EventOutcomeRow = InferOutput<typeof EventOutcomeRowSchema>;

/** `event send`: one record per event sent. */
export const EventSendOutputSchema = object({
  eventId: pipe(string(), description("ID of the event sent")),
  file: pipe(
    optional(string()),
    description("File the event was read from, when it came from one"),
  ),
});
