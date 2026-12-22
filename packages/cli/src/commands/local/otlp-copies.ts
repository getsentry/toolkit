/**
 * Spans that an app sent twice, through its Sentry SDK and through an OTLP
 * exporter on the same tracer. Both copies have the same trace and span ID,
 * and Local shows only the SDK's.
 *
 * Copies are left out when spans are read, not when they arrive: the two can
 * arrive in either order, and one OTLP batch can mix copies with spans that
 * only OTLP sent.
 *
 * Browser-safe and dependency-free: the CLI and the Local viewer share it.
 */

/**
 * Item header field that marks spans Local converted from OTLP. Attributes
 * can't tell: an SDK that runs on OpenTelemetry puts its own `sentry.origin`
 * on the spans it shares with the exporter.
 */
export const OTLP_ITEM_HEADER = "otlp";

/** How many SDK spans a tail remembers, oldest dropped first. */
const MAX_TAIL_SPANS = 10_000;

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

/** Create a filter that remembers up to `limit` SDK spans. */
export function createOtlpCopyFilter(limit = Infinity): OtlpCopyFilter {
  const sdkSpans = new Set<string>();
  const add = (key: string) => {
    sdkSpans.add(key);
    if (sdkSpans.size > limit) {
      const [oldest] = sdkSpans;
      sdkSpans.delete(oldest as string);
    }
  };
  return {
    learn(header, payload) {
      const fields = record(payload);
      if (header["type"] === "transaction") {
        const root = record(record(fields["contexts"])["trace"]);
        add(spanKey(root));
        for (const span of list(fields["spans"]))
          add(spanKey(span, root["trace_id"]));
      } else if (header["type"] === "span" && !header[OTLP_ITEM_HEADER]) {
        for (const span of list(fields["items"] ?? [payload]))
          add(spanKey(span));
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

/** `envelope` without the copies `filter` knows; undefined when none is left. */
function stripEnvelope<H extends Fields>(
  filter: OtlpCopyFilter,
  [header, items]: Envelope<H>,
): Envelope<H> | undefined {
  const kept = items.flatMap(([itemHeader, payload]): Envelope<H>[1] => {
    const rest = filter.strip(itemHeader, payload);
    return rest ? [[itemHeader, rest]] : [];
  });
  return kept.length || !items.length ? [header, kept] : undefined;
}

/** `entries` without the OTLP copies of spans an SDK sent in any of them. */
export function withoutOtlpCopies<
  H extends Fields,
  T extends { envelope: Envelope<H> },
>(entries: readonly (T & { envelope: Envelope<H> })[]): T[] {
  const filter = createOtlpCopyFilter();
  for (const { envelope } of entries)
    for (const [header, payload] of envelope[1]) filter.learn(header, payload);
  return entries.flatMap((entry) => {
    const envelope = stripEnvelope(filter, entry.envelope);
    return envelope ? [{ ...entry, envelope }] : [];
  });
}

/**
 * Create the filter of one tail, which leaves out of each envelope the OTLP
 * copies of spans an SDK sent earlier; undefined when nothing is left to
 * print. A copy that arrived before the SDK's span is already printed.
 */
export function createOtlpCopyTracker() {
  const filter = createOtlpCopyFilter(MAX_TAIL_SPANS);
  return <H extends Fields>(envelope: Envelope<H>): Envelope<H> | undefined => {
    for (const [header, payload] of envelope[1]) filter.learn(header, payload);
    return stripEnvelope(filter, envelope);
  };
}

/** See {@link createOtlpCopyTracker}. */
export type OtlpCopyTracker = ReturnType<typeof createOtlpCopyTracker>;

/**
 * A buffered envelope as a tail prints it, by `tracker`; undefined when it
 * holds only copies. One that didn't parse is unchanged.
 */
export function stripContainerCopies<
  H extends Fields,
  C extends { getParsedEnvelope: () => { envelope: Envelope<H> } | null },
>(tracker: OtlpCopyTracker, container: C): C | undefined {
  const parsed = container.getParsedEnvelope();
  if (!parsed) return container;
  const envelope = tracker(parsed.envelope);
  return (
    envelope && {
      ...container,
      getParsedEnvelope: () => ({ ...parsed, envelope }),
    }
  );
}
