/** What the items of a trace are: failed spans, and errors among the spans. */

import type { TraceIssue, TraceSpan } from "../../types/index.js";

/**
 * Span statuses that are not failures: `ok`, OTel's `unset`, and the two that
 * Sentry's failure rate also leaves out, `cancelled` and `unknown`.
 */
const NON_FAILED_SPAN_STATUSES = new Set([
  "ok",
  "unset",
  "cancelled",
  "unknown",
]);

/** Whether a span status marks a failed span, such as `internal_error` or `error`. */
export function isFailedSpanStatus(status: unknown): boolean {
  return (
    typeof status === "string" &&
    status !== "" &&
    !NON_FAILED_SPAN_STATUSES.has(status.toLowerCase())
  );
}

/** Span attribute with the span's status, such as `ok` or `internal_error`. */
export const SPAN_STATUS_ATTRIBUTE = "span.status";

/**
 * Whether an item of a trace is an error or issue occurrence, not a span.
 * The trace endpoint puts one among the root spans when its span is missing.
 */
export function isTraceIssue(item: TraceSpan): item is TraceSpan & TraceIssue {
  return item.event_type === "error" || item.event_type === "occurrence";
}

/** The span's status when the trace was requested with it. */
export function traceSpanStatus(span: TraceSpan): unknown {
  return span.additional_attributes?.[SPAN_STATUS_ATTRIBUTE];
}
