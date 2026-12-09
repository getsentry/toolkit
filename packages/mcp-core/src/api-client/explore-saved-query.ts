import { z } from "zod";

const nullableText = z.string().nullish();
const nullableTexts = z.array(z.string()).nullish();
const metricSchema = z.strictObject({
  name: z.string(),
  type: z.enum(["counter", "gauge", "distribution"]),
  unit: nullableText,
});

const visualizationSchema = z.strictObject({
  yAxes: z.array(z.string()),
  chartType: z
    .int()
    .optional()
    .describe(
      "Explore chart type: 0 bar, 1 line, 2 area, 3 heatmap. Omit to use the dataset default.",
    ),
  transformations: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "Ordered fill(...) and smooth(...) expressions. Use [] to clear.",
    ),
});

const aggregateFieldSchema = visualizationSchema
  .extend({
    yAxes: visualizationSchema.shape.yAxes.optional(),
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

const querySchema = z.strictObject({
  mode: z.enum(["samples", "aggregate"]),
  query: nullableText.describe("Sentry search filter."),
  fields: nullableTexts,
  orderby: nullableText,
  groupby: nullableTexts,
  visualize: z.array(visualizationSchema).nullish(),
  aggregateField: z
    .array(aggregateFieldSchema)
    .nullish()
    .describe(
      "Ordered charts and groupings. Use separate chart entries for duplicate axes with different transformations.",
    ),
  aggregateOrderby: nullableText,
  metric: metricSchema.nullish(),
  caseInsensitive: z.boolean().optional(),
});

export const exploreSavedQueryDefinition = z.strictObject({
  name: z.string().trim().min(1).max(255),
  dataset: z.enum([
    "spans",
    "logs",
    "metrics",
    "segment_spans",
    "replays",
    "ai_conversations",
  ]),
  projects: z
    .array(z.int().min(-1))
    .optional()
    .describe("Project IDs. Use [-1] for All Projects or [] for My Projects."),
  query: z.array(querySchema).min(1),
  statsPeriod: nullableText.describe(
    "Relative time range, such as 24h. Use null to clear.",
  ),
  start: nullableText.describe(
    "Absolute start time in ISO 8601. Set with end.",
  ),
  end: nullableText.describe("Absolute end time in ISO 8601. Set with start."),
  interval: nullableText.describe(
    "Bucket size, such as 5m. Use null to clear.",
  ),
  environment: nullableTexts,
  crossEvents: z
    .array(
      z.strictObject({
        query: z.string(),
        type: z.enum(["spans", "logs", "metrics"]),
        metric: metricSchema.nullish(),
      }),
    )
    .max(2)
    .optional(),
  agent: nullableTexts,
  errorsOnly: z.boolean().nullish(),
  queryPriority: z.enum(["normal", "faster"]).nullish(),
});

export type ExploreSavedQueryDefinition = z.infer<
  typeof exploreSavedQueryDefinition
>;

export const exploreSavedQueryResponse = z.object({
  ...exploreSavedQueryDefinition.shape,
  id: z.string(),
  projects: z.array(z.int()),
  expired: z.boolean(),
});
