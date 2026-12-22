/**
 * Output schemas of the `sentry local` commands.
 */

import {
  array,
  boolean,
  description,
  type InferOutput,
  looseObject,
  nullable,
  number,
  object,
  optional,
  picklist,
  pipe,
  record,
  string,
  unknown,
} from "valibot";

/** An optional string field with a description. */
const text = (about: string) => pipe(optional(string()), description(about));

/** An optional number field with a description. */
const count = (about: string) => pipe(optional(number()), description(about));

/**
 * One record of the NDJSON stream `sentry local` and `sentry local run`
 * write with `--json`: one line per envelope item, or per log entry and
 * span of an item. Which fields a record has depends on its `type`.
 */
export const LocalObservationSchema = looseObject({
  schema_version: pipe(
    number(),
    description("Version of the record format, bumped on breaking changes"),
  ),
  type: pipe(
    string(),
    description(
      "error, message, invalid, transaction, span, log, replay_event, replay_recording, or the envelope item type",
    ),
  ),
  timestamp: count("Epoch seconds"),
  envelope_id: text("ID of the envelope the record came in"),
  event_id: text("Event ID, when the SDK sent one"),
  trace_id: text("Trace ID"),
  span_id: text("Span ID (span records)"),
  level: text("Level the SDK sent, such as error, warning, or warn"),
  message: text("Error, message, or log text"),
  error_type: text("Exception type (error records)"),
  logger: text("Logger name (error and message records)"),
  filename: text("File of the most relevant stack frame (error records)"),
  lineno: count("Line of that frame"),
  colno: count("Column of that frame"),
  function: text("Function of that frame"),
  op: text("Operation (transaction and span records)"),
  label: text("Display name (transaction and span records)"),
  metadata: pipe(
    optional(array(string())),
    description("Details shown next to the label, such as the model"),
  ),
  duration_ms: count("Duration in milliseconds"),
  status: text("Status (transaction and span records)"),
  span_count: count("Number of spans (transaction records)"),
  failed_span_count: count(
    "Number of failed spans, when any failed (transaction records)",
  ),
  attributes: pipe(
    optional(record(string(), unknown())),
    description(
      "Custom attributes; with --attributes, also the ones the SDK adds",
    ),
  ),
  source: text("Where the record came from, such as server or browser"),
  replay_id: text("Replay ID (replay records)"),
  segment_id: count("Replay segment number (replay records)"),
});

/** One record of the `sentry local` NDJSON stream. */
export type LocalObservation = InferOutput<typeof LocalObservationSchema>;

/** `local daemon start` and `restart`: the running daemon. */
export const LocalDaemonStateSchema = object({
  host: pipe(string(), description("Loopback host the daemon listens on")),
  pid: pipe(number(), description("Daemon process ID")),
  port: pipe(number(), description("Control-plane port")),
  version: pipe(number(), description("Discovery protocol version")),
});

/** The public state of the running Local daemon. */
export type LocalDaemonPublicState = InferOutput<typeof LocalDaemonStateSchema>;

/** `local daemon status`. */
export const LocalDaemonStatusSchema = object({
  daemon: pipe(
    nullable(LocalDaemonStateSchema),
    description("The running daemon; null when none runs"),
  ),
});

/** `local daemon stop`. */
export const LocalDaemonStopSchema = object({
  stopped: pipe(boolean(), description("Whether a running daemon was stopped")),
  reason: pipe(
    optional(string()),
    description("Why nothing was stopped (not running)"),
  ),
  capturingSessions: pipe(
    array(
      object({
        id: pipe(string(), description("Session ID")),
        label: pipe(string(), description("Session label")),
      }),
    ),
    description("Open sessions the stop ended; their apps still send to it"),
  ),
});

/** A Local telemetry session, without its buffers and leases. */
export const LocalSessionSchema = object({
  id: pipe(string(), description("Session ID")),
  label: pipe(string(), description("Session label")),
  cwd: pipe(string(), description("Working directory it was created in")),
  clientId: text("Idempotency key it was created with"),
  createdAt: pipe(number(), description("Creation time, epoch milliseconds")),
  lastActivityAt: pipe(
    number(),
    description("Time of its last envelope or change, epoch milliseconds"),
  ),
  state: pipe(
    picklist(["open", "retained"]),
    description("open takes envelopes; retained keeps them after close"),
  ),
  expiresAt: count("When a retained session is deleted, epoch milliseconds"),
  maxEnvelopes: pipe(number(), description("Envelopes it retains at most")),
});

/** `local session create` and `view`: the session and where SDKs send to it. */
export const LocalSessionWithUrlsSchema = object({
  ...LocalSessionSchema.entries,
  ingestUrl: pipe(string(), description("URL that takes its envelopes")),
  streamUrl: pipe(string(), description("URL that streams its telemetry")),
  dsn: pipe(string(), description("DSN that sends to it")),
});

/** `local session list`. */
export const LocalSessionListSchema = object({
  sessions: pipe(
    array(LocalSessionSchema),
    description("Sessions, most recently active first"),
  ),
});

/** `local session retention`: how many envelopes a session keeps. */
export const LocalRetentionSchema = object({
  maxEnvelopes: pipe(number(), description("Envelopes it retains at most")),
  retainedEnvelopes: pipe(number(), description("Envelopes it holds now")),
});

/** `local session reset`: the daemon accepted the request. */
export const LocalOkSchema = object({
  ok: pipe(boolean(), description("Always true")),
});

/** One retained envelope of a Local session. */
export const LocalEnvelopeListEntrySchema = object({
  id: pipe(string(), description("Envelope ID")),
  contentType: pipe(string(), description("Content type it was sent with")),
  itemTypes: pipe(
    array(string()),
    description("Type of each item, such as event, transaction, or log"),
  ),
});

/** `local envelope list`. */
export const LocalEnvelopeListSchema = object({
  envelopes: pipe(
    array(LocalEnvelopeListEntrySchema),
    description("Retained envelopes, oldest first"),
  ),
});

/** `local envelope view`: one raw envelope. */
export const LocalEnvelopeSchema = object({
  id: pipe(string(), description("Envelope ID")),
  contentType: pipe(string(), description("Content type it was sent with")),
  data: pipe(string(), description("The raw envelope, base64-encoded")),
});

/** One decoded envelope of a Local session, summarized from its main item. */
export const LocalEventSummarySchema = object({
  eventId: pipe(
    string(),
    description(
      "Event ID, <replay_id>:<segment_id> for a replay segment, or the envelope ID",
    ),
  ),
  envelopeId: pipe(string(), description("Envelope ID")),
  itemTypes: pipe(array(string()), description("Type of each item")),
  type: text(
    "error, message, or the item type, such as transaction, log, or span",
  ),
  level: text("Event or log level"),
  title: text("Error, message, log text, or transaction or span name"),
  timestamp: text("When the SDK recorded it, ISO 8601"),
  traceId: text("Trace ID, when the item or envelope header has one"),
  count: count("Logs in a log batch, or spans in a span batch"),
  process: text(
    "Process of a `local run --session` that sent it: its --app name, or its position",
  ),
  receivedAt: text("When the receiver accepted it, ISO 8601"),
});

/** `local event list`. */
export const LocalEventListSchema = object({
  events: pipe(
    array(LocalEventSummarySchema),
    description(
      "Decoded envelopes, oldest first; with --limit, the newest of them",
    ),
  ),
});

/** `local event view`: the summary plus the decoded envelope. */
export const LocalEventSchema = object({
  ...LocalEventSummarySchema.entries,
  envelope: pipe(
    unknown(),
    description("The decoded envelope: [header, [[item header, payload], …]]"),
  ),
});

/** An error or message event of a Local trace. */
export const LocalTraceErrorSchema = object({
  eventId: text("Event ID"),
  level: text("Event level"),
  title: pipe(string(), description("Error or message")),
  timestamp: count("When the SDK recorded it, epoch seconds"),
});

/** A log of a Local trace. */
export const LocalTraceLogSchema = object({
  level: text("Log level"),
  body: pipe(string(), description("Log text")),
  timestamp: count("When the SDK recorded it, epoch seconds"),
});

/** One `local trace list` entry. */
export const LocalTraceSummarySchema = object({
  traceId: pipe(string(), description("Trace ID")),
  root: text(
    "Name of the earliest root span, or of the first error when there are no spans",
  ),
  rootOp: text("Operation of the earliest root span"),
  startTimestamp: count("Earliest start, epoch seconds"),
  durationMs: count("From the earliest start to the latest end, milliseconds"),
  spanCount: pipe(number(), description("Spans in the trace")),
  failedSpanCount: pipe(number(), description("Spans with a failed status")),
  errorCount: pipe(number(), description("Error and message events")),
  logCount: pipe(number(), description("Logs")),
  processes: pipe(
    optional(array(string())),
    description(
      "Processes of a `local run --session` that sent some of it, by --app name or position",
    ),
  ),
});

/** `local trace list`. */
export const LocalTraceListSchema = object({
  traces: pipe(
    array(LocalTraceSummarySchema),
    description(
      "Traces of the session, latest start first; with --limit, the newest of them",
    ),
  ),
});

/** `local trace view`: the summary, the span tree, and what has no span. */
export const LocalTraceViewSchema = object({
  ...LocalTraceSummarySchema.entries,
  spans: pipe(
    array(unknown()),
    description(
      "Root spans in the shape of the trace API's spans (span_id, op, description, start_timestamp, duration, status), each with its children, errors and logs nested",
    ),
  ),
  errors: pipe(
    array(LocalTraceErrorSchema),
    description("Errors whose span is not in the session"),
  ),
  logs: pipe(
    array(LocalTraceLogSchema),
    description("Logs whose span is not in the session"),
  ),
});

/** One process a `local run --session` started, as the daemon reports it. */
export const LocalProcessSchema = object({
  name: pipe(
    string(),
    description("Process name: its --app name, or its position"),
  ),
  command: pipe(string(), description("Command line it runs")),
  state: pipe(
    picklist(["starting", "running", "restarting", "exited"]),
    description("starting, running, restarting, or exited"),
  ),
  pid: count("Process ID until it has ended"),
  startedAt: count("When it last started, epoch milliseconds"),
  restarts: pipe(number(), description("How often it was restarted")),
  exitCode: count("Exit code once it exited on its own"),
  signal: text("Signal that ended it"),
  ready: pipe(
    optional(boolean()),
    description(
      "Whether it runs and its readiness_probe, if any, passes, or it exited with success; missing from an older run",
    ),
  ),
  runPid: count("Process ID of its run, when `run --detach` started it"),
});

/** `local session view`: the session, with the processes of its runs. */
export const LocalSessionViewSchema = object({
  ...LocalSessionWithUrlsSchema.entries,
  processes: pipe(
    optional(array(LocalProcessSchema)),
    description(
      "Processes of the session's runs, in start order; missing from an older daemon",
    ),
  ),
});

/** `local session restart`. */
export const LocalProcessListSchema = object({
  processes: pipe(
    array(LocalProcessSchema),
    description("Processes of the session's runs, in start order"),
  ),
});

/** One process of a `local run`, as the run reports it to the daemon. */
export type LocalProcess = InferOutput<typeof LocalProcessSchema>;

/** `local log list`. */
export const LocalLogListSchema = object({
  logs: pipe(
    array(
      object({
        body: pipe(string(), description("Log text, without ANSI codes")),
        level: text("Level the SDK sent, such as info, warn, or error"),
        timestamp: count("When the SDK wrote it, epoch seconds"),
        traceId: text("Trace it was written in"),
        spanId: text("Span it was written in"),
        process: text(
          "Process of a `local run --session` that sent it: its --app name, or its position",
        ),
      }),
    ),
    description("Logs, oldest first; with --limit, the newest of them"),
  ),
  hasMore: pipe(boolean(), description("Whether --limit left out older logs")),
});
