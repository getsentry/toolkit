/**
 * Output schemas of the `sentry span` commands.
 */

import {
  array,
  description,
  looseObject,
  nullable,
  number,
  object,
  optional,
  pipe,
  record,
  string,
  unknown,
} from "valibot";

/**
 * A span as `span list` outputs it: a {@link SpanListItem} with the fields
 * `spanListItemToFlatSpan` renames, plus any custom attributes `--fields`
 * requested.
 */
export const FlatSpanSchema = pipe(
  looseObject({
    span_id: pipe(string(), description("Span ID")),
    trace_id: optional(pipe(string(), description("Trace ID"))),
    parent_span_id: optional(
      nullable(pipe(string(), description("Parent span ID"))),
    ),
    op: optional(
      pipe(string(), description("Span operation (e.g. http.client, db)")),
    ),
    description: optional(
      nullable(pipe(string(), description("Span description"))),
    ),
    duration_ms: optional(pipe(number(), description("Duration (ms)"))),
    start_timestamp: pipe(number(), description("Start time (Unix seconds)")),
    project_slug: optional(pipe(string(), description("Project slug"))),
    transaction: optional(pipe(string(), description("Transaction name"))),
  }),
  description("Span list item"),
);

/** A span `span view` lists as an ancestor or child. */
const SpanRefSchema = object({
  span_id: string(),
  op: optional(string()),
  description: optional(nullable(string())),
});

/** One span in `span view`. */
export const SpanViewItemSchema = object({
  span_id: pipe(string(), description("Span ID")),
  parent_span_id: pipe(
    optional(nullable(string())),
    description("Parent span ID"),
  ),
  trace_id: pipe(string(), description("Trace ID")),
  op: pipe(optional(string()), description("Span operation")),
  description: pipe(
    optional(nullable(string())),
    description("Span description"),
  ),
  start_timestamp: pipe(number(), description("Start time (Unix seconds)")),
  end_timestamp: pipe(
    optional(number()),
    description("End time (Unix seconds)"),
  ),
  duration: pipe(optional(number()), description("Duration (ms)")),
  project_slug: pipe(optional(string()), description("Project slug")),
  transaction: pipe(optional(string()), description("Transaction name")),
  depth: pipe(number(), description("Depth in the span tree")),
  ancestors: pipe(
    array(SpanRefSchema),
    description("Ancestor spans, root first: span_id, op, description"),
  ),
  children: pipe(
    array(SpanRefSchema),
    description("Direct children: span_id, op, description"),
  ),
  data: pipe(
    optional(record(string(), unknown())),
    description("The span's attributes, when fetched"),
  ),
});
