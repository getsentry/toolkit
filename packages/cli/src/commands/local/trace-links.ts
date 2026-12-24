/**
 * Trace links between services, for `local run --verify` with several
 * commands or `--session`: a segment (a transaction, or a streamed segment
 * span) whose parent span is in another segment. That is what a service that
 * continues another service's trace sends, such as a backend request started
 * by a browser `fetch`.
 */

import { record, text, traceId as traceIdOf } from "./payload-values.js";
import { groupSpansBySegment, type SegmentSpan } from "./span-segments.js";
import { envelopeReceivedAt } from "./viewer-protocol.js";

/** A decoded envelope as the Local stream sends it: header and items. */
export type TraceLinkEnvelope = readonly [
  Record<string, unknown>,
  readonly (readonly [Record<string, unknown>, unknown])[],
];

/** One end of a {@link TraceLink}. */
export type TraceLinkSpan = {
  spanId: string;
  /** The span's name or description, when the SDK sent one. */
  name: string | undefined;
  /** The SDK that sent it, from the envelope header or the event. */
  sdk: string | undefined;
};

/** A segment of one service whose parent span another service sent. */
export type TraceLink = {
  traceId: string;
  parent: TraceLinkSpan;
  child: TraceLinkSpan;
};

/** A segment that continues a trace, and the parent span it names. */
type SegmentStart = TraceLinkSpan & { parentSpanId: string };

/** The spans of one envelope that trace links read. */
type EnvelopeSpans = {
  /** Every span, keyed by `<trace_id>:<span_id>`. */
  spans: Map<string, TraceLinkSpan>;
  /** Segments that name a parent span, with their trace ID. */
  segments: { traceId: string; segment: SegmentStart }[];
};

/** Read one span into `out`, as a segment start when `isSegment`. */
function addSpan(
  out: EnvelopeSpans,
  raw: Record<string, unknown>,
  {
    isSegment,
    sdk,
    traceId,
  }: { isSegment: boolean; sdk: string | undefined; traceId: string },
): void {
  const spanId = text(raw["span_id"]);
  if (!spanId) {
    return;
  }
  const span = {
    spanId,
    name: text(raw["name"]) ?? text(raw["description"]) ?? text(raw["op"]),
    sdk,
  };
  out.spans.set(`${traceId}:${spanId}`, span);
  const parentSpanId = text(raw["parent_span_id"]);
  if (isSegment && parentSpanId) {
    out.segments.push({ traceId, segment: { ...span, parentSpanId } });
  }
}

/**
 * Read a transaction: its root span (`contexts.trace`) starts a segment, and
 * its `spans` belong to it.
 */
function addTransaction(
  out: EnvelopeSpans,
  payload: Record<string, unknown>,
  headerSdk: string | undefined,
): void {
  const trace = record(record(payload["contexts"])["trace"]);
  const traceId = traceIdOf(trace["trace_id"]);
  if (!traceId) {
    return;
  }
  const sdk = text(record(payload["sdk"])["name"]) ?? headerSdk;
  addSpan(
    out,
    { ...trace, name: text(payload["transaction"]) ?? trace["op"] },
    { isSegment: true, sdk, traceId },
  );
  const spans = Array.isArray(payload["spans"]) ? payload["spans"] : [];
  for (const span of spans) {
    const raw = record(span);
    addSpan(out, raw, {
      isSegment: false,
      sdk,
      traceId: traceIdOf(raw["trace_id"]) ?? traceId,
    });
  }
}

/**
 * Read a span item: a streamed batch (`items`), or one standalone span.
 * {@link groupSpansBySegment} decides which spans start a segment.
 */
function addSpanItem(
  out: EnvelopeSpans,
  payload: Record<string, unknown>,
  headerSdk: string | undefined,
): void {
  const items = (
    Array.isArray(payload["items"]) ? payload["items"] : [payload]
  ).map(record);
  const segmentHeads = new Set(
    groupSpansBySegment(items as SegmentSpan[])
      .filter((group) => group.isSegment)
      .map((group) => group.head),
  );
  for (const raw of items) {
    const traceId = traceIdOf(raw["trace_id"]);
    if (!traceId) {
      continue;
    }
    const attributes = record(raw["attributes"]);
    const sdk =
      text(record(attributes["sentry.sdk.name"])["value"]) ?? headerSdk;
    addSpan(out, raw, {
      isSegment: segmentHeads.has(raw) || raw["is_segment"] === true,
      sdk,
      traceId,
    });
  }
}

/** The spans of a decoded envelope's transactions and span items. */
function envelopeSpans(envelope: TraceLinkEnvelope): EnvelopeSpans {
  const out: EnvelopeSpans = { spans: new Map(), segments: [] };
  const [header, items] = envelope;
  const headerSdk = text(record(header["sdk"])["name"]);
  for (const [itemHeader, payload] of items) {
    if (itemHeader["type"] === "transaction") {
      addTransaction(out, record(payload), headerSdk);
    } else if (itemHeader["type"] === "span") {
      addSpanItem(out, record(payload), headerSdk);
    }
  }
  return out;
}

/** Finds the first {@link TraceLink} in the envelopes it is given. */
export type TraceLinkTracker = {
  /** Read an envelope; returns the first link once its two ends arrived. */
  add: (envelope: TraceLinkEnvelope) => TraceLink | undefined;
  /** How many traces sent spans so far. */
  traceCount: () => number;
  /** How many segments name a parent span that never arrived. */
  orphanCount: () => number;
};

/**
 * Track spans across envelopes, in any order, until one segment's parent span
 * has arrived too. The two ends can come from different envelopes,
 * processes, and SDKs, and a parent can arrive before or after its child.
 *
 * Envelopes the receiver took before `since` (epoch milliseconds) are
 * skipped: a receiver or session that the run attaches to replays what it
 * already holds, and an earlier run's trace proves nothing about this one.
 * An envelope without the receiver's uuidv7 ID counts, as it can't be dated.
 *
 * Known false positive: one service that starts a separate transaction under
 * one of its own spans, such as with `forceTransaction`, also links two
 * segments. Accepted because it is rare, and spans name only their segment,
 * not the process that sent them, so segments can't tell the two apart.
 */
export function createTraceLinkTracker({
  since,
}: { since?: number } = {}): TraceLinkTracker {
  const spans = new Map<string, TraceLinkSpan>();
  /** Segments whose parent has not arrived, keyed by `<trace>:<parent>`. */
  const orphans = new Map<string, SegmentStart>();
  const traces = new Set<string>();
  let found: TraceLink | undefined;

  const link = (
    traceId: string,
    parent: TraceLinkSpan,
    { spanId, name, sdk }: SegmentStart,
  ): TraceLink => {
    found = { traceId, parent, child: { spanId, name, sdk } };
    return found;
  };

  return {
    add(envelope) {
      if (found) {
        return found;
      }
      const id = text(envelope[0]["__spotlight_envelope_id"]);
      const at = id ? envelopeReceivedAt(id) : undefined;
      if (since !== undefined && at !== undefined && at < since) {
        return;
      }
      const read = envelopeSpans(envelope);
      for (const [key, span] of read.spans) {
        spans.set(key, span);
        traces.add(key.slice(0, key.indexOf(":")));
      }
      // A new segment whose parent arrived, now or before.
      for (const { traceId, segment } of read.segments) {
        const key = `${traceId}:${segment.parentSpanId}`;
        const parent = spans.get(key);
        if (parent) {
          return link(traceId, parent, segment);
        }
        orphans.set(key, segment);
      }
      // A new span that an earlier segment named as its parent.
      for (const [key, parent] of read.spans) {
        const segment = orphans.get(key);
        if (segment) {
          return link(key.slice(0, key.indexOf(":")), parent, segment);
        }
      }
      return;
    },
    traceCount: () => traces.size,
    orphanCount: () => orphans.size,
  };
}
