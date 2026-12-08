/**
 * One row from `GET /organizations/{org}/timeseries-annotations/`.
 *
 * Not in `@sentry/api`. This schema is the server row. `looseObject` keeps a
 * field the server adds later. Rarity is on that response and is left out of
 * list JSON by the command, because `jsonExclude` does not run when a list
 * command sets `jsonTransform`.
 */

import {
  type InferOutput,
  boolean,
  description,
  looseObject,
  nullable,
  object,
  optional,
  picklist,
  pipe,
  record,
  string,
  unknown,
} from "valibot";

const actor = object({
  type: pipe(string(), description("Actor kind, such as user")),
  id: pipe(string(), description("Actor id")),
});

/** One timeseries annotation, as the list endpoint returns it. */
export const TimeseriesAnnotationSchema = looseObject({
  id: pipe(string(), description("Id of this annotation")),
  organizationId: pipe(string(), description("Organization id")),
  projectId: pipe(
    optional(nullable(string())),
    description(
      "Project id. Empty when the annotation applies to the whole organization.",
    ),
  ),
  environmentId: pipe(
    optional(nullable(string())),
    description("Environment id"),
  ),
  startTimestamp: pipe(
    string(),
    description(
      "When the external event happened, or when a range starts (ISO 8601)",
    ),
  ),
  endTimestamp: pipe(
    nullable(string()),
    description(
      "When a range is resolved (ISO 8601). Empty for a point, and while a range is still open.",
    ),
  ),
  intervalType: pipe(
    picklist(["point", "range"]),
    description("point is one moment. range is a stretch of time."),
  ),
  annotationType: pipe(
    string(),
    description("Kind of external event. A closed set, plus custom."),
  ),
  scope: pipe(
    optional(string()),
    description(
      "global applies to every timeline. A dataset scope applies to that dataset's charts: spans, logs, tracemetrics, errors, or occurrences.",
    ),
  ),
  severity: pipe(optional(string()), description("low, medium, or high")),
  pinned: pipe(
    boolean(),
    description("Whether the chart keeps this annotation drawn"),
  ),
  title: pipe(string(), description("Short label")),
  description: pipe(string(), description("The external event, in text")),
  tags: pipe(
    optional(nullable(record(string(), unknown()))),
    description("Extra metadata for this annotation"),
  ),
  createdBy: pipe(optional(nullable(actor)), description("Who recorded it")),
  createdByLabel: pipe(
    optional(nullable(string())),
    description("Label for a recorder that is not a user"),
  ),
  dateAdded: pipe(
    string(),
    description("When the row was recorded (ISO 8601)"),
  ),
  dateUpdated: pipe(
    optional(nullable(string())),
    description("When the row was last changed (ISO 8601)"),
  ),
});

/** One timeseries annotation row. */
export type TimeseriesAnnotation = InferOutput<
  typeof TimeseriesAnnotationSchema
>;
