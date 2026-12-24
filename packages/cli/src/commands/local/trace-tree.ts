/**
 * A trace of a Local session: its spans from every process in one tree, with
 * its errors under the span they happened in.
 */

import {
  type StreamedSpan,
  summarizeEvent,
} from "../../lib/formatters/local.js";
import { stripAnsi } from "../../lib/formatters/strip-ansi.js";
import type { TraceSpan } from "../../types/index.js";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import { logEntries, readLog } from "./log-list.js";
import { record, text, traceId as traceIdOf } from "./payload-values.js";
import { parseEventTimestamp } from "./timestamp.js";

/** An error or message event, shown under the span it happened in. */
type LocalTraceError = {
  eventId?: string;
  level?: string;
  title: string;
  /** Seconds since the epoch. */
  timestamp?: number;
};

/**
 * A span in the tree, in the shape of the hosted trace API's spans so the
 * same code reads both.
 */
export type LocalTraceSpan = Omit<TraceSpan, "children" | "errors"> & {
  children: LocalTraceSpan[];
  errors?: LocalTraceError[];
};

/** A trace: its span tree, and what has no span. */
export type LocalTraceView = {
  spans: LocalTraceSpan[];
  /** Errors whose span is not in the session. */
  errors: LocalTraceError[];
};

type Collected = {
  spans: Map<string, LocalTraceSpan>;
  errors: { spanId: string | undefined; error: LocalTraceError }[];
};

/** A span node with only the fields that have values. */
function spanNode(fields: {
  span_id: string;
  parent_span_id?: string | undefined;
  op?: string | undefined;
  description?: string | undefined;
  start?: unknown;
  end?: unknown;
  transaction?: string | undefined;
  event_id?: string | undefined;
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
    start_timestamp: parseEventTimestamp(fields.start) ?? 0,
    ...(end !== undefined && { end_timestamp: end }),
    ...(fields.event_id && { event_id: fields.event_id }),
    children: [],
  };
}

/** The trace's entry, made when there is none. */
function collected(traces: Map<string, Collected>, traceId: string): Collected {
  let trace = traces.get(traceId);
  if (!trace) {
    trace = { spans: new Map(), errors: [] };
    traces.set(traceId, trace);
  }
  return trace;
}

function addTransaction(
  traces: Map<string, Collected>,
  payload: Record<string, unknown>,
): void {
  const context = record(record(payload["contexts"])["trace"]);
  const traceId = traceIdOf(context["trace_id"]);
  const rootId = text(context["span_id"]);
  if (!(traceId && rootId)) return;
  const trace = collected(traces, traceId);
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
      transaction: name ?? "Transaction",
      event_id: text(payload["event_id"]),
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
  otlp: boolean,
): void {
  const traceId = traceIdOf(span["trace_id"]);
  const spanId = text(span["span_id"]);
  if (!(traceId && spanId)) return;
  const attributes = record((span as StreamedSpan).attributes);
  const { spans } = collected(traces, traceId);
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
    }),
  );
}

function addEvent(
  traces: Map<string, Collected>,
  payload: Record<string, unknown>,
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
  collected(traces, traceId).errors.push({
    spanId: text(context["span_id"]),
    error,
  });
}

/** Spans and errors of every trace in `envelopes`, by trace ID. */
function collectTraces(
  envelopes: readonly ParsedReceiverEnvelope[],
): Map<string, Collected> {
  const traces = new Map<string, Collected>();
  for (const { envelope } of envelopes) {
    for (const [header, payload] of envelope[1]) {
      switch (header.type) {
        case "transaction":
          addTransaction(traces, payload);
          break;
        case "span": {
          const otlp = header["otlp"] === true;
          if (Array.isArray(payload["items"])) {
            for (const span of payload["items"])
              addSpan(traces, record(span), otlp);
          } else {
            addSpan(traces, payload, otlp);
          }
          break;
        }
        case "event":
          addEvent(traces, payload);
          break;
        case "log":
          for (const entry of logEntries(payload)) {
            // A trace can have only logs; its tree is then empty.
            const { traceId } = readLog(entry);
            if (traceId) collected(traces, traceId);
          }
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

/** Link spans to their parents, and errors to their spans. */
function buildView(trace: Collected): LocalTraceView {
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
  for (const span of trace.spans.values()) span.errors?.sort(byTime);
  errors.sort(byTime);
  return { spans: roots, errors };
}

/** The trace with this ID, in lowercase, or undefined when there is none. */
export function findTrace(
  envelopes: readonly ParsedReceiverEnvelope[],
  traceId: string,
): LocalTraceView | undefined {
  const trace = collectTraces(envelopes).get(traceId);
  return trace && buildView(trace);
}
