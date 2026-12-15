import { z } from "zod";

const nullableText = z.string().nullish();
const nullableTexts = z.array(z.string()).nullish();

const chartType = z
  .int()
  .optional()
  .describe(
    "Explore chart type: 0 bar, 1 line, 2 area, 3 heatmap. Omit to use the dataset default.",
  );
const transformations = z
  .array(z.string().min(1))
  .optional()
  .describe("Ordered fill(...) and smooth(...) expressions. Use [] to clear.");

/**
 * Saved-query definition. The objects inside `query` and `crossEvents` keep
 * keys this schema doesn't know, so a query list read from Sentry can be sent
 * back unchanged after Sentry adds a field.
 */
function definitionSchema<
  Dataset extends z.ZodType<string>,
  Mode extends z.ZodType<string>,
  MetricType extends z.ZodType<string>,
  EventType extends z.ZodType<string>,
  QueryPriority extends z.ZodType<string>,
>(enums: {
  dataset: Dataset;
  mode: Mode;
  metricType: MetricType;
  eventType: EventType;
  queryPriority: QueryPriority;
}) {
  const metric = z.looseObject({
    name: z.string(),
    type: enums.metricType,
    unit: nullableText,
  });
  const visualization = z.looseObject({
    yAxes: z.array(z.string()),
    chartType,
    transformations,
  });
  const aggregateField = z
    .looseObject({
      yAxes: z.array(z.string()).optional(),
      chartType,
      transformations,
      groupBy: z.string().optional(),
    })
    .refine(
      ({ groupBy, yAxes, chartType, transformations }) =>
        groupBy === undefined
          ? yAxes !== undefined
          : yAxes === undefined &&
            chartType === undefined &&
            transformations === undefined,
      { message: "Specify yAxes for a chart or groupBy for a grouping." },
    );
  const query = z.looseObject({
    mode: enums.mode,
    query: nullableText.describe("Sentry search filter."),
    fields: nullableTexts,
    orderby: nullableText,
    groupby: nullableTexts,
    visualize: z.array(visualization).nullish(),
    aggregateField: z
      .array(aggregateField)
      .nullish()
      .describe(
        "Ordered charts and groupings. Use separate chart entries for duplicate axes with different transformations.",
      ),
    aggregateOrderby: nullableText,
    metric: metric.nullish(),
    caseInsensitive: z.boolean().optional(),
  });

  return z.strictObject({
    name: z.string().trim().min(1).max(255),
    dataset: enums.dataset,
    projects: z
      .array(z.int().min(-1))
      .optional()
      .describe(
        "Project IDs. Use [-1] for All Projects or [] for My Projects.",
      ),
    query: z.array(query).min(1),
    statsPeriod: nullableText.describe(
      "Relative time range, such as 24h. Use null to clear.",
    ),
    start: nullableText.describe(
      "Absolute start time in ISO 8601. Set with end.",
    ),
    end: nullableText.describe(
      "Absolute end time in ISO 8601. Set with start.",
    ),
    interval: nullableText.describe(
      "Bucket size, such as 5m. Use null to clear.",
    ),
    environment: nullableTexts,
    crossEvents: z
      .array(
        z.looseObject({
          query: z.string(),
          type: enums.eventType,
          metric: metric.nullish(),
        }),
      )
      .max(2)
      .optional(),
    agent: nullableTexts,
    errorsOnly: z.boolean().nullish(),
    queryPriority: enums.queryPriority.nullish(),
  });
}

/** What callers may send: Sentry's accepted values for each enum. */
export const exploreSavedQueryDefinition = definitionSchema({
  dataset: z.enum([
    "spans",
    "logs",
    "metrics",
    "segment_spans",
    "replays",
    "ai_conversations",
  ]),
  mode: z.enum(["samples", "aggregate"]),
  metricType: z.enum(["counter", "gauge", "distribution", "histogram"]),
  eventType: z.enum(["spans", "logs", "metrics"]),
  queryPriority: z.enum(["normal", "faster"]),
});

/**
 * What Sentry stores and returns. Enum values are plain strings, so a value
 * Sentry adds later still reads.
 */
const exploreSavedQueryRecord = definitionSchema({
  dataset: z.string(),
  mode: z.string(),
  metricType: z.string(),
  eventType: z.string(),
  queryPriority: z.string(),
});

export type ExploreSavedQueryDefinition = z.infer<
  typeof exploreSavedQueryDefinition
>;

/** Body for a saved-query POST or PUT. */
export type ExploreSavedQueryWrite = z.infer<typeof exploreSavedQueryRecord>;

export const exploreSavedQueryResponse = z.object({
  ...exploreSavedQueryRecord.shape,
  id: z.string(),
  projects: z.array(z.int()),
  expired: z.boolean(),
});
