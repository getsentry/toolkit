/**
 * Spans that an app sent twice, through its Sentry SDK and through an OTLP
 * exporter on the same tracer. Both copies have the same trace and span ID,
 * and Local shows only the SDK's.
 *
 * Copies are left out when spans are read, not when they arrive: the two can
 * arrive in either order, and one OTLP batch can mix copies with spans that
 * only OTLP sent. For the same reason the live output shows both: it prints
 * each span as it arrives.
 *
 * Browser-safe and dependency-free: the CLI and the Local viewer share it.
 */

/**
 * Item header field that marks spans Local converted from OTLP. Attributes
 * can't tell: an SDK that runs on OpenTelemetry puts its own `sentry.origin`
 * on the spans it shares with the exporter.
 */
export const OTLP_ITEM_HEADER = "otlp";

type Fields = Record<string, unknown>;

/** Learns the spans SDKs sent, and leaves out OTLP's copies of them. */
export type OtlpCopyFilter = {
  /** Remember the spans of an item, unless they came from OTLP. */
  learn: (header: Fields, payload: unknown) => void;
  /**
   * The item's payload without the copies of learned spans: the same object
   * when it has none, undefined when nothing else is left.
   */
  strip: <T>(header: Fields, payload: T) => T | undefined;
};

function record(value: unknown): Fields {
  return typeof value === "object" && value !== null ? (value as Fields) : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function spanKey(span: unknown, traceId?: unknown): string {
  const { trace_id: ownTraceId = traceId, span_id: spanId } = record(span);
  return `${String(ownTraceId)}:${String(spanId)}`.toLowerCase();
}

/** Create an {@link OtlpCopyFilter} that has learned no spans yet. */
export function createOtlpCopyFilter(): OtlpCopyFilter {
  const sdkSpans = new Set<string>();
  return {
    learn(header, payload) {
      const fields = record(payload);
      if (header["type"] === "transaction") {
        const root = record(record(fields["contexts"])["trace"]);
        sdkSpans.add(spanKey(root));
        for (const span of list(fields["spans"]))
          sdkSpans.add(spanKey(span, root["trace_id"]));
      } else if (header["type"] === "span" && !header[OTLP_ITEM_HEADER]) {
        for (const span of list(fields["items"] ?? [payload]))
          sdkSpans.add(spanKey(span));
      }
    },
    strip(header, payload) {
      if (header["type"] !== "span" || !header[OTLP_ITEM_HEADER])
        return payload;
      const { items } = record(payload);
      const spans = list(items ?? [payload]);
      const kept = spans.filter((span) => !sdkSpans.has(spanKey(span)));
      if (kept.length === spans.length) return payload;
      return kept.length ? { ...payload, items: kept } : undefined;
    },
  };
}

/** A decoded envelope: its header, and items of a header and a payload. */
type Envelope<H extends Fields> = [
  H,
  [header: Fields & { type?: string }, payload: Fields][],
];

/** `entries` without the OTLP copies of spans an SDK sent in any of them. */
export function withoutOtlpCopies<
  H extends Fields,
  T extends { envelope: Envelope<H> },
>(entries: readonly (T & { envelope: Envelope<H> })[]): T[] {
  const filter = createOtlpCopyFilter();
  for (const { envelope } of entries)
    for (const [header, payload] of envelope[1]) filter.learn(header, payload);
  return entries.flatMap((entry) => {
    const [envelopeHeader, items] = entry.envelope;
    const kept = items.flatMap(([header, payload]): typeof items => {
      const rest = filter.strip(header, payload);
      return rest ? [[header, rest]] : [];
    });
    if (items.length && !kept.length) return [];
    const envelope: Envelope<H> = [envelopeHeader, kept];
    return [{ ...entry, envelope }];
  });
}
