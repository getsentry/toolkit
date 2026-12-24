/**
 * Traces of a Local session for `local trace list` and `local trace view`:
 * spans from every process joined by trace ID into one tree, with each
 * trace's errors and logs under the span they happened in.
 */

import {
  type StreamedSpan,
  summarizeEvent,
} from "../../lib/formatters/local.js";
import { isFailedSpanStatus } from "../../lib/formatters/trace-items.js";
import { stripAnsi } from "../../lib/formatters/strip-ansi.js";
import type {
  LocalTraceErrorSchema,
  LocalTraceLogSchema,
  LocalTraceSummarySchema,
} from "../../output-schemas/local.js";
import type { TraceSpan } from "../../types/index.js";
import type { InferOutput } from "valibot";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import { matchEventIds } from "./event-lookup.js";
import { parseEventTimestamp } from "./timestamp.js";

/** An error or message event, shown under the span it happened in. */
export type LocalTraceError = InferOutput<typeof LocalTraceErrorSchema>;

/** A log, shown under the span it was written in. */
export type LocalTraceLog = InferOutput<typeof LocalTraceLogSchema>;

/**
 * A span in the tree, in the shape of the hosted trace API's spans so the
 * same summary code reads both. `status` is the SDK's span status.
 */
export type LocalTraceSpan = Omit<TraceSpan, "children" | "errors"> & {
  status?: string;
  /** SDK platform of the process that sent the span, on segment roots. */
  platform?: string;
  children: LocalTraceSpan[];
  errors?: LocalTraceError[];
  logs?: LocalTraceLog[];
};

/** One `local trace list` entry. */
export type LocalTraceSummary = InferOutput<typeof LocalTraceSummarySchema>;

/** `local trace view` data: the summary, the span tree, and what has no span. */
export type LocalTraceView = LocalTraceSummary & {
  spans: LocalTraceSpan[];
  /** Errors whose span is not in the session. */
  errors: LocalTraceError[];
  /** Logs whose span is not in the session. */
  logs: LocalTraceLog[];
};

type Collected = {
  spans: Map<string, LocalTraceSpan>;
  errors: { spanId: string | undefined; error: LocalTraceError }[];
  logs: { spanId: string | undefined; log: LocalTraceLog }[];
  /** Names of the run's processes that sent any of it. */
  processes: Set<string>;
};

/** `code` of the control plane's 409 body for a trace ID prefix that matches several traces. */
export const AMBIGUOUS_TRACE_CODE = "ambiguous_trace";

const TRACE_ID_RE = /^[0-9a-f]{32}$/i;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function traceIdOf(value: unknown): string | undefined {
  return typeof value === "string" && TRACE_ID_RE.test(value)
    ? value.toLowerCase()
    : undefined;
}

/** A span node with only the fields that have values. */
function spanNode(fields: {
  span_id: string;
  parent_span_id?: string | undefined;
  op?: string | undefined;
  description?: string | undefined;
  start?: unknown;
  end?: unknown;
  status?: string | undefined;
  transaction?: string | undefined;
  event_id?: string | undefined;
  platform?: string | undefined;
}): LocalTraceSpan {
  const end = parseEventTimestamp(fields.end);
  return {
    span_id: fields.span_id,
    ...(fields.parent_span_id && { parent_span_id: fields.parent_span_id }),
    ...(fields.op && { op: fields.op }),
    ...(fields.description && { description: fields.description }),
    ...(fields.transaction && {
      transaction: fields.transaction,
      is_transaction: true,
    }),
    ...(fields.status && { status: fields.status }),
    start_timestamp: parseEventTimestamp(fields.start) ?? 0,
    ...(end !== undefined && { end_timestamp: end }),
    ...(fields.event_id && { event_id: fields.event_id }),
    ...(fields.platform && { platform: fields.platform }),
    children: [],
  };
}

/** The trace's entry, which notes `process` as one that sent part of it. */
function collected(
  traces: Map<string, Collected>,
  traceId: string,
  process: string | undefined,
): Collected {
  let trace = traces.get(traceId);
  if (!trace) {
    trace = { spans: new Map(), errors: [], logs: [], processes: new Set() };
    traces.set(traceId, trace);
  }
  if (process) trace.processes.add(process);
  return trace;
}

function addTransaction(
  traces: Map<string, Collected>,
  payload: Record<string, unknown>,
  process: string | undefined,
): void {
  const context = record(record(payload["contexts"])["trace"]);
  const traceId = traceIdOf(context["trace_id"]);
  const rootId = text(context["span_id"]);
  if (!(traceId && rootId)) return;
  const trace = collected(traces, traceId, process);
  const name = text(payload["transaction"]);
  trace.spans.set(
    rootId,
    spanNode({
      span_id: rootId,
      parent_span_id: text(context["parent_span_id"]),
      op: text(context["op"]),
      description: name,
      start: payload["start_timestamp"],
      end: payload["timestamp"],
      status: text(context["status"]),
      transaction: name ?? "Transaction",
      event_id: text(payload["event_id"]),
      platform: text(payload["platform"]),
    }),
  );
  const spans = Array.isArray(payload["spans"]) ? payload["spans"] : [];
  for (const span of spans.map(record)) {
    const spanId = text(span["span_id"]);
    if (!spanId) continue;
    trace.spans.set(
      spanId,
      spanNode({
        span_id: spanId,
        parent_span_id: text(span["parent_span_id"]) ?? rootId,
        op: text(span["op"]),
        description: text(span["description"]),
        start: span["start_timestamp"],
        end: span["timestamp"],
        status: text(span["status"]),
      }),
    );
  }
}

/**
 * A standalone span: a v1 span payload, or one span of a v2 `items` batch. One
 * from OTLP (`otlp`) never replaces the copy that a Sentry SDK sent.
 */
function addSpan(
  traces: Map<string, Collected>,
  span: Record<string, unknown>,
  process: string | undefined,
  otlp: boolean,
): void {
  const traceId = traceIdOf(span["trace_id"]);
  const spanId = text(span["span_id"]);
  if (!(traceId && spanId)) return;
  const attributes = record((span as StreamedSpan).attributes);
  const { spans } = collected(traces, traceId, process);
  if (otlp && spans.has(spanId)) return;
  spans.set(
    spanId,
    spanNode({
      span_id: spanId,
      parent_span_id: text(span["parent_span_id"]),
      op: text(span["op"]) ?? text(record(attributes["sentry.op"])["value"]),
      description: text(span["description"]) ?? text(span["name"]),
      start: span["start_timestamp"],
      end: span["end_timestamp"] ?? span["timestamp"],
      status: text(span["status"]),
    }),
  );
}

function addEvent(
  traces: Map<string, Collected>,
  payload: Record<string, unknown>,
  process: string | undefined,
): void {
  const context = record(record(payload["contexts"])["trace"]);
  const traceId = traceIdOf(context["trace_id"]);
  if (!traceId) return;
  const summary = summarizeEvent(payload);
  const error: LocalTraceError = {
    title: stripAnsi(
      summary.kind === "error"
        ? `${summary.errorType}: ${summary.text}`
        : summary.text,
    ),
  };
  const eventId = text(payload["event_id"]);
  if (eventId) error.eventId = eventId;
  if (summary.level) error.level = summary.level;
  const timestamp = parseEventTimestamp(payload["timestamp"]);
  if (timestamp !== undefined) error.timestamp = timestamp;
  collected(traces, traceId, process).errors.push({
    spanId: text(context["span_id"]),
    error,
  });
}

function attributeValue(log: Record<string, unknown>, key: string): unknown {
  return record(record(log["attributes"])[key])["value"];
}

/** The entries of a `log` item, one per log. */
export function logEntries(
  payload: Record<string, unknown>,
): Record<string, unknown>[] {
  return Array.isArray(payload["items"]) ? payload["items"].map(record) : [];
}

/** One log of a log batch, with the trace and span it was written in. */
export function readLog(entry: Record<string, unknown>): {
  traceId: string | undefined;
  spanId: string | undefined;
  log: LocalTraceLog;
} {
  const log: LocalTraceLog = { body: stripAnsi(text(entry["body"]) ?? "") };
  const level = text(entry["level"]);
  if (level) log.level = level;
  const timestamp = parseEventTimestamp(entry["timestamp"]);
  if (timestamp !== undefined) log.timestamp = timestamp;
  return {
    traceId:
      traceIdOf(entry["trace_id"]) ??
      traceIdOf(attributeValue(entry, "sentry.trace.trace_id")),
    spanId:
      text(entry["span_id"]) ??
      text(attributeValue(entry, "sentry.trace.parent_span_id")),
    log,
  };
}

function addLogs(
  traces: Map<string, Collected>,
  payload: Record<string, unknown>,
  process: string | undefined,
): void {
  for (const entry of logEntries(payload)) {
    const { traceId, spanId, log } = readLog(entry);
    if (traceId) collected(traces, traceId, process).logs.push({ spanId, log });
  }
}

/** Spans, errors, and logs of every trace in `envelopes`, by trace ID. */
function collectTraces(
  envelopes: readonly ParsedReceiverEnvelope[],
): Map<string, Collected> {
  const traces = new Map<string, Collected>();
  for (const { envelope, process } of envelopes) {
    for (const [header, payload] of envelope[1]) {
      switch (header.type) {
        case "transaction":
          addTransaction(traces, payload, process);
          break;
        case "span": {
          const otlp = header["otlp"] === true;
          if (Array.isArray(payload["items"])) {
            for (const span of payload["items"])
              addSpan(traces, record(span), process, otlp);
          } else {
            addSpan(traces, payload, process, otlp);
          }
          break;
        }
        case "event":
          addEvent(traces, payload, process);
          break;
        case "log":
          addLogs(traces, payload, process);
          break;
        default:
          break;
      }
    }
  }
  return traces;
}

const byStart = (a: LocalTraceSpan, b: LocalTraceSpan) =>
  a.start_timestamp - b.start_timestamp;

const byTime = (
  a: { timestamp?: number | undefined },
  b: { timestamp?: number | undefined },
) => (a.timestamp ?? 0) - (b.timestamp ?? 0);

/** Link spans to their parents, and errors and logs to their spans. */
function buildView(traceId: string, trace: Collected): LocalTraceView {
  const roots: LocalTraceSpan[] = [];
  for (const span of trace.spans.values()) span.children = [];
  for (const span of trace.spans.values()) {
    const parent =
      span.parent_span_id === undefined || span.parent_span_id === null
        ? undefined
        : trace.spans.get(span.parent_span_id);
    if (parent && parent !== span) parent.children.push(span);
    else roots.push(span);
  }
  // Spans whose parents form a loop reach no root; cut each loop at one span
  // so every span shows once and the tree stays serializable.
  const reached = new Set<LocalTraceSpan>();
  const reach = (span: LocalTraceSpan): void => {
    reached.add(span);
    for (const child of span.children) if (!reached.has(child)) reach(child);
  };
  for (const root of roots) reach(root);
  for (const span of trace.spans.values()) {
    if (reached.has(span)) continue;
    const parent = trace.spans.get(span.parent_span_id ?? "");
    if (parent) parent.children = parent.children.filter((c) => c !== span);
    roots.push(span);
    reach(span);
  }
  for (const span of trace.spans.values()) span.children.sort(byStart);
  roots.sort(byStart);

  const errors: LocalTraceError[] = [];
  for (const { spanId, error } of trace.errors) {
    const span = spanId === undefined ? undefined : trace.spans.get(spanId);
    if (span) (span.errors ??= []).push(error);
    else errors.push(error);
  }
  const logs: LocalTraceLog[] = [];
  for (const { spanId, log } of trace.logs) {
    const span = spanId === undefined ? undefined : trace.spans.get(spanId);
    if (span) (span.logs ??= []).push(log);
    else logs.push(log);
  }
  for (const span of trace.spans.values()) {
    span.errors?.sort(byTime);
    span.logs?.sort(byTime);
  }
  errors.sort(byTime);
  logs.sort(byTime);

  const spans = [...trace.spans.values()];
  const starts = spans.map((span) => span.start_timestamp).filter(Boolean);
  const ends = spans.flatMap((span) =>
    span.end_timestamp === undefined ? [] : [span.end_timestamp],
  );
  const start = starts.length > 0 ? Math.min(...starts) : undefined;
  const end = ends.length > 0 ? Math.max(...ends) : undefined;
  const root = roots[0];
  const firstError = trace.errors.map(({ error }) => error).sort(byTime)[0];
  const summary: LocalTraceSummary = {
    traceId,
    spanCount: spans.length,
    failedSpanCount: spans.filter((span) => isFailedSpanStatus(span.status))
      .length,
    errorCount: trace.errors.length,
    logCount: trace.logs.length,
  };
  const rootName = root?.transaction ?? root?.description ?? firstError?.title;
  if (rootName) summary.root = rootName;
  if (root?.op) summary.rootOp = root.op;
  const startTimestamp = start ?? firstError?.timestamp;
  if (startTimestamp !== undefined) summary.startTimestamp = startTimestamp;
  if (start !== undefined && end !== undefined && end >= start) {
    // Whole microseconds, without float noise such as 6651.999950408936.
    summary.durationMs = Math.round((end - start) * 1e6) / 1000;
  }
  if (trace.processes.size > 0) {
    summary.processes = [...trace.processes].sort();
  }
  return { ...summary, spans: roots, errors, logs };
}

/** Every trace in the session, newest first. */
export function listTraces(
  envelopes: readonly ParsedReceiverEnvelope[],
): LocalTraceSummary[] {
  return [...collectTraces(envelopes)]
    .map(([traceId, trace]) => {
      const {
        spans: _spans,
        errors: _errors,
        logs: _logs,
        ...summary
      } = buildView(traceId, trace);
      return summary;
    })
    .sort((a, b) => (b.startTimestamp ?? 0) - (a.startTimestamp ?? 0));
}

/**
 * The trace that `reference`, a trace ID or a prefix of at least
 * 8 characters, selects: its view, every
 * matching ID when there are several, or undefined when none matches.
 */
export function findTrace(
  envelopes: readonly ParsedReceiverEnvelope[],
  reference: string,
): { view: LocalTraceView } | { matches: string[] } | undefined {
  const traces = collectTraces(envelopes);
  const matches = matchEventIds([...traces.keys()], reference.toLowerCase());
  if (matches.length > 1) return { matches };
  const traceId = matches[0];
  const trace = traceId === undefined ? undefined : traces.get(traceId);
  return traceId && trace ? { view: buildView(traceId, trace) } : undefined;
}
