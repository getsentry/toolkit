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

const intervalParam = z
  .string()
  .regex(/^[1-9]\d*[smhdw]$/)
  .optional()
  .describe("Bucket size such as 5m or 1h. Omit to let Sentry choose.");

const TIME_SERIES_DESCRIPTION =
  "Return an ungrouped time series of these aggregates over the time range instead of rows, run as written with the query. Omit fields and sort.";

/** `timeSeries` input for datasets that support fill and smooth. */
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
          "Axes in request order. Repeat an aggregate to apply different transformations.",
        ),
      interval: intervalParam,
    })
    .optional()
    .describe(
      `${TIME_SERIES_DESCRIPTION} Set the bucket size with timeSeries.interval, such as 1h.`,
    );
}

/**
 * `timeSeries` input for the errors dataset, where Sentry rejects
 * transformations.
 */
export function buildTimeSeriesParam(yAxisDescription: string) {
  return z
    .strictObject({
      axes: z
        .array(
          z.strictObject({
            yAxis: timeSeriesAxisSchema.shape.yAxis.describe(yAxisDescription),
          }),
        )
        .min(1)
        .max(8)
        .describe("Axes in request order."),
      interval: intervalParam,
    })
    .optional()
    .describe(TIME_SERIES_DESCRIPTION);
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
