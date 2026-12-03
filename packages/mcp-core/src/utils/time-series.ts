import { z } from "zod";

const timeSeriesAxisSchema = z.strictObject({
  yAxis: z.string().trim().min(1),
  transformations: z
    .array(z.string().trim().min(1))
    .max(2)
    .optional()
    .describe(
      "Ordered Sentry functions. Use at most one fill (e.g. fill(locf), fill(zero), fill(linear)) and one smooth (e.g. smooth(sma,5), smooth(ema,5,0.4), smooth(asap)).",
    ),
});

export function buildTransformedTimeSeriesParam(
  yAxisDescription = "Aggregate such as count() or p95(span.duration).",
) {
  const axisSchema = timeSeriesAxisSchema.extend({
    yAxis: timeSeriesAxisSchema.shape.yAxis.describe(yAxisDescription),
  });
  return z
    .strictObject({
      axes: z
        .array(axisSchema)
        .min(1)
        .max(8)
        .describe(
          "Axes in request order. Repeat an aggregate to apply different transformations. At least one axis must specify transformations.",
        ),
      interval: z
        .string()
        .regex(/^[1-9]\d*[smhdw]$/)
        .optional()
        .describe("Bucket size such as 5m or 1h. Omit to let Sentry choose."),
    })
    .refine(({ axes }) => axes.some((axis) => axis.transformations?.length), {
      path: ["axes"],
      message: "Specify at least one transformation in timeSeries.axes.",
    })
    .optional()
    .describe(
      "Run an ungrouped transformed time series using Sentry search syntax in query. Omit fields and sort.",
    );
}

export type TimeSeriesAxis = z.output<typeof timeSeriesAxisSchema>;

export interface TimeSeriesQuery {
  axes: readonly TimeSeriesAxis[];
  interval?: string | null | undefined;
}

export function toExploreVisualize({ yAxis, transformations }: TimeSeriesAxis) {
  return {
    yAxes: [yAxis],
    ...(transformations?.length && { transformations }),
  };
}
