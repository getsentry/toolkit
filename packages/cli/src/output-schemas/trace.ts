/**
 * Output schemas of the `sentry trace` commands.
 */

import {
  array,
  description,
  nullable,
  number,
  object,
  optional,
  pipe,
  string,
} from "valibot";
import { opaque } from "./output.js";

// Also validate the API responses at runtime, so they stay in
// `types/sentry.ts`.
export { TraceLogSchema, TransactionListItemSchema } from "../types/sentry.js";

/** `trace view`: the trace summary, with its span tree. */
export const TraceViewOutputSchema = object({
  traceId: pipe(string(), description("Trace ID")),
  duration: pipe(number(), description("Trace duration in milliseconds")),
  spanCount: pipe(number(), description("Spans in the trace")),
  projects: pipe(array(string()), description("Slugs of the projects in it")),
  rootTransaction: pipe(
    optional(string()),
    description("Name of the root transaction"),
  ),
  rootOp: pipe(optional(string()), description("Operation of the root span")),
  startTimestamp: pipe(
    number(),
    description("When the trace started, in Unix seconds"),
  ),
  replayId: pipe(
    optional(nullable(string())),
    description(
      "Newest replay linked to the trace, null when there is none; absent when the lookup failed",
    ),
  ),
  spans: pipe(
    opaque<unknown[]>(),
    description(
      "Root spans, each with span_id, op, description, timestamps and project_slug, its attributes under data (--full or --json), and its children",
    ),
  ),
});
