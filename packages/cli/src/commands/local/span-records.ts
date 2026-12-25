/**
 * Flat span records of a Local session, with their attributes, for the
 * Sentry API routes the daemon serves (`sentry-api.ts`): span search and
 * span details. `trace-tree.ts` builds the span tree of `trace view`.
 */

import type { ParsedReceiverEnvelope } from "./envelope.js";
import { parseEventTimestamp } from "./timestamp.js";

/** An attribute value the search and detail routes can return. */
export type LocalAttributeValue = string | number | boolean;

/** One span, from a transaction event or a standalone span item. */
export type LocalSpanRecord = {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string | undefined;
  readonly op?: string | undefined;
  readonly description?: string | undefined;
  readonly status?: string | undefined;
  /** Seconds since the epoch. */
  readonly start: number;
  /** Seconds since the epoch. */
  readonly end?: number | undefined;
  /** A segment root: a transaction, or a span flagged `is_segment`. */
  readonly isTransaction: boolean;
  /** Name of the segment the span belongs to. */
  readonly transaction?: string | undefined;
  readonly platform?: string | undefined;
  readonly sdkName?: string | undefined;
  /** Name of the run's process that sent it. */
  readonly process?: string | undefined;
  readonly attributes: Readonly<Record<string, LocalAttributeValue>>;
};

const TRACE_ID_RE = /^[0-9a-f]{32}$/i;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function isAttributeValue(value: unknown): value is LocalAttributeValue {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** Plain values of an object, such as span `data` or event `tags`. */
function plainAttributes(value: unknown): Record<string, LocalAttributeValue> {
  const attributes: Record<string, LocalAttributeValue> = {};
  for (const [key, entry] of Object.entries(record(value))) {
    if (isAttributeValue(entry)) attributes[key] = entry;
  }
  return attributes;
}

/** Values of span v2 and log typed attributes (`{ key: { type, value } }`). */
export function typedAttributes(
  value: unknown,
): Record<string, LocalAttributeValue> {
  const attributes: Record<string, LocalAttributeValue> = {};
  for (const [key, entry] of Object.entries(record(value))) {
    const inner = record(entry)["value"];
    if (isAttributeValue(inner)) attributes[key] = inner;
  }
  return attributes;
}

function traceIdOf(value: unknown): string | undefined {
  return typeof value === "string" && TRACE_ID_RE.test(value)
    ? value.toLowerCase()
    : undefined;
}

function sdkNameOf(payload: Record<string, unknown>): string | undefined {
  return text(record(payload["sdk"])["name"]);
}

function fromTransaction(
  payload: Record<string, unknown>,
  out: LocalSpanRecord[],
): void {
  const context = record(record(payload["contexts"])["trace"]);
  const traceId = traceIdOf(context["trace_id"]);
  const rootId = text(context["span_id"]);
  if (!(traceId && rootId)) return;
  const transaction = text(payload["transaction"]);
  const platform = text(payload["platform"]);
  const sdkName = sdkNameOf(payload);
  const shared = {
    ...plainAttributes(payload["tags"]),
    ...(text(payload["environment"]) && {
      environment: text(payload["environment"]) as string,
    }),
    ...(text(payload["release"]) && {
      release: text(payload["release"]) as string,
    }),
  };
  out.push({
    traceId,
    spanId: rootId,
    parentSpanId: text(context["parent_span_id"]),
    op: text(context["op"]),
    description: transaction,
    status: text(context["status"]),
    start: parseEventTimestamp(payload["start_timestamp"]) ?? 0,
    end: parseEventTimestamp(payload["timestamp"]),
    isTransaction: true,
    transaction,
    platform,
    sdkName,
    attributes: { ...shared, ...plainAttributes(context["data"]) },
  });
  const spans = Array.isArray(payload["spans"]) ? payload["spans"] : [];
  for (const span of spans.map(record)) {
    const spanId = text(span["span_id"]);
    if (!spanId) continue;
    out.push({
      traceId,
      spanId,
      parentSpanId: text(span["parent_span_id"]) ?? rootId,
      op: text(span["op"]),
      description: text(span["description"]),
      status: text(span["status"]),
      start: parseEventTimestamp(span["start_timestamp"]) ?? 0,
      end: parseEventTimestamp(span["timestamp"]),
      isTransaction: false,
      transaction,
      platform,
      sdkName,
      attributes: {
        ...shared,
        ...plainAttributes(span["tags"]),
        ...plainAttributes(span["data"]),
      },
    });
  }
}

/** A standalone span: a v1 span payload, or one span of a v2 `items` batch. */
function fromSpan(span: Record<string, unknown>, out: LocalSpanRecord[]): void {
  const traceId = traceIdOf(span["trace_id"]);
  const spanId = text(span["span_id"]);
  if (!(traceId && spanId)) return;
  const attributes = {
    ...plainAttributes(span["data"]),
    ...typedAttributes(span["attributes"]),
  };
  const parentSpanId = text(span["parent_span_id"]);
  const isTransaction =
    span["is_segment"] === true ||
    attributes["sentry.segment.id"] === spanId ||
    !parentSpanId;
  const name = text(span["name"]) ?? text(span["description"]);
  out.push({
    traceId,
    spanId,
    parentSpanId,
    op: text(span["op"]) ?? text(attributes["sentry.op"]),
    description: name,
    status: text(span["status"]),
    start: parseEventTimestamp(span["start_timestamp"]) ?? 0,
    end: parseEventTimestamp(span["end_timestamp"] ?? span["timestamp"]),
    isTransaction,
    transaction:
      text(attributes["sentry.segment.name"]) ??
      (isTransaction ? name : undefined),
    platform: text(attributes["sentry.platform"]),
    sdkName: text(attributes["sentry.sdk.name"]),
    attributes,
  });
}

/** `later`, with what only `earlier` has filled in. */
function mergeRecords(
  earlier: LocalSpanRecord,
  later: LocalSpanRecord,
): LocalSpanRecord {
  const defined = Object.fromEntries(
    Object.entries(later).filter(([, value]) => value !== undefined),
  );
  return {
    ...earlier,
    ...defined,
    isTransaction: earlier.isTransaction || later.isTransaction,
    attributes: { ...earlier.attributes, ...later.attributes },
  };
}

type EnvelopeSpans = { otlp: LocalSpanRecord[]; sdk: LocalSpanRecord[] };

/**
 * The spans of envelopes already read, for as long as the envelopes are
 * retained. `trace view --json` asks for a trace's spans one at a time, and
 * each request reads every envelope.
 */
const spansByEnvelope = new WeakMap<ParsedReceiverEnvelope, EnvelopeSpans>();

function envelopeSpans(parsed: ParsedReceiverEnvelope): EnvelopeSpans {
  const known = spansByEnvelope.get(parsed);
  if (known) return known;
  const { envelope, process } = parsed;
  const spans: EnvelopeSpans = { otlp: [], sdk: [] };
  for (const [header, payload] of envelope[1]) {
    const out: LocalSpanRecord[] = [];
    if (header.type === "transaction") {
      fromTransaction(payload, out);
    } else if (header.type === "span") {
      const items = payload["items"];
      if (Array.isArray(items)) {
        for (const span of items) fromSpan(record(span), out);
      } else {
        fromSpan(payload, out);
      }
    }
    const source = header["otlp"] ? spans.otlp : spans.sdk;
    for (const span of out) source.push({ ...span, process });
  }
  spansByEnvelope.set(parsed, spans);
  return spans;
}

/**
 * Every span in `envelopes` once. An app that sends through both a Sentry SDK
 * and an OTLP exporter, or to both Spotlight and a DSN, delivers the same span
 * twice; the copies become one record. The SDK's values win over OTLP's
 * whichever arrived first, so OTLP spans are merged first.
 */
export function collectSpanRecords(
  envelopes: readonly ParsedReceiverEnvelope[],
): LocalSpanRecord[] {
  const read = envelopes.map(envelopeSpans);
  const spans = new Map<string, LocalSpanRecord>();
  for (const span of [
    ...read.flatMap(({ otlp }) => otlp),
    ...read.flatMap(({ sdk }) => sdk),
  ]) {
    const key = `${span.traceId}:${span.spanId}`;
    const earlier = spans.get(key);
    spans.set(key, earlier ? mergeRecords(earlier, span) : span);
  }
  return [...spans.values()];
}
