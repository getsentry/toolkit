/**
 * Human charts/tables and JSON output for Explore aggregates bucketed over time.
 * Keeps response metadata and bucket values intact for machine consumers.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import type { EventsTimeSeriesResponse } from "../api/explore.js";
import type { TimeseriesAnnotation } from "../api/timeseries-annotations.js";
import { type ChartMarker, formatLegendLabel } from "./chart-presentation.js";
import { formatExploreTimeSeriesChart } from "./explore-timeseries-chart.js";
import { filterFields } from "./json.js";
import { renderMarkdown } from "./markdown.js";
import { buildMetaColumns } from "./meta-table.js";
import { formatTable } from "./table.js";
import {
  formatDurationCompact,
  formatDurationCompactMs,
  formatUtcTimestamp,
} from "./time-utils.js";

/** An API response with the query scope used by human output. */
export type ExploreTimeSeriesData = EventsTimeSeriesResponse & {
  /** API dataset used for this query. */
  dataset: string;
  /** Organization slug, omitted from JSON output. */
  org: string;
  /** Optional project slug, omitted from JSON output. */
  project?: string | undefined;
  /**
   * Annotations overlapping the window, oldest first: external, non-telemetry
   * events that could change how much data Sentry receives. Omitted with
   * --no-annotations, or when the organization has no annotations feature.
   */
  annotations?: readonly TimeseriesAnnotation[] | undefined;
  /** More annotations overlap the window than were fetched; the oldest are left out. */
  annotationsTruncated?: boolean | undefined;
};

type TimeSeries = EventsTimeSeriesResponse["timeSeries"][number];
type Bucket = TimeSeries["values"][number];

/** Explain why a bucket is incomplete without describing retained data as pending. */
function formatBucketStatus(bucket: Bucket): string {
  if (!bucket.incomplete) {
    return "";
  }
  switch (bucket.incompleteReason) {
    case "NOT_ELAPSED":
      return "Window not elapsed";
    case "INGESTION_PENDING":
      return "Ingestion pending";
    case "OUTSIDE_RETENTION":
      return "Outside retention";
    default:
      return "Incomplete";
  }
}

/**
 * Index of the bucket each annotation starts in: the last bucket that starts
 * at or before it. A range that began before the window lands in the first.
 */
function annotationBuckets(
  series: TimeSeries,
  annotations: readonly TimeseriesAnnotation[],
): number[] {
  return annotations.map((annotation) => {
    const time = Date.parse(annotation.startTimestamp);
    return Math.max(
      0,
      series.values.findLastIndex((bucket) => bucket.timestamp <= time),
    );
  });
}

/**
 * One chart marker per bucket that has annotations, labeled with their key
 * numbers. Annotations are oldest first, so a bucket's numbers are consecutive.
 */
function chartMarkers(buckets: readonly number[]): ChartMarker[] {
  const markers: ChartMarker[] = [];
  for (const [index, bucket] of buckets.entries()) {
    const number = String(index + 1);
    const last = markers.at(-1);
    if (last?.bucket === bucket) {
      last.label = `${last.label.split("-")[0]}-${number}`;
    } else {
      markers.push({ bucket, label: number });
    }
  }
  return markers;
}

/** Inline text naming one annotation: its type and title. */
function annotationLabel(annotation: TimeseriesAnnotation): string {
  return `${inlineCode(annotation.annotationType)} ${text(annotation.title)}`;
}

/** Render one measure, retaining metadata and exact values for graph gaps. */
function formatSeries(
  series: TimeSeries,
  annotations: readonly TimeseriesAnnotation[],
): { output: string; charted: boolean } {
  const buckets = annotationBuckets(series, annotations);
  const chart =
    series.values.length > 0
      ? formatExploreTimeSeriesChart(series, chartMarkers(buckets))
      : undefined;
  const details: string[] = [];
  // Every admitted Explore chart has room for its single fitted legend label.
  // Keep the original expression when its fitted label omits more than syntax.
  if (!chart || formatLegendLabel(series.yAxis).abbreviated) {
    details.push(`**${text(series.yAxis)}${chart ? "" : " over time"}**`);
  }
  details.push(`Interval: ${formatDurationCompactMs(series.meta.interval)}`);
  // The typed axis formatter appends units only for duration and size values.
  const unitOnAxis =
    chart &&
    (series.meta.valueType === "duration" || series.meta.valueType === "size");
  if (
    !unitOnAxis &&
    series.meta.valueUnit &&
    series.meta.valueUnit !== "none"
  ) {
    details.push(`Unit: ${text(series.meta.valueUnit)}`);
  }

  if (series.meta.dataScanned === "partial") {
    details.push("Only part of the available data was scanned.");
  }
  if (series.values.some((bucket) => bucket.confidence === "low")) {
    details.push(
      "Some buckets have low confidence; treat their values as estimates.",
    );
  }
  if (
    series.values.some(
      (bucket) => bucket.sampleRate != null && bucket.sampleRate < 1,
    )
  ) {
    details.push("Results include sampled data.");
  }

  const caption = renderMarkdown(details.join(chart ? " · " : "\n\n"));
  if (series.values.length === 0) {
    return {
      output: `${caption}\n\nNo time buckets returned.`,
      charted: false,
    };
  }

  if (!chart) {
    // The table flags each bucket's annotations in place of chart markers.
    const cells = series.values.map(() => [] as string[]);
    for (const [index, bucket] of buckets.entries()) {
      const annotation = annotations[index];
      if (annotation) {
        cells[bucket]?.push(annotationLabel(annotation));
      }
    }
    const table = formatBuckets(
      series,
      series.values,
      annotations.length > 0 ? cells.map((cell) => cell.join("; ")) : undefined,
    );
    return { output: `${caption}\n\n${table}`, charted: false };
  }
  const gaps = series.values.filter(
    (bucket) => bucket.value === null || bucket.incomplete,
  );
  const gapDetails =
    gaps.length > 0
      ? `\n\n${renderMarkdown("Missing or incomplete buckets:")}\n\n${formatBuckets(series, gaps)}`
      : "";
  return { output: `${chart}\n${caption}${gapDetails}`, charted: true };
}

/**
 * Use the same typed cells for the full fallback and the chart's gap details.
 * `annotationCells`, aligned with `buckets`, adds an ANNOTATIONS column.
 */
function formatBuckets(
  series: TimeSeries,
  buckets: Bucket[],
  annotationCells?: readonly string[],
): string {
  const rows = buckets.map((bucket, index) => ({
    time: formatUtcTimestamp(bucket.timestamp),
    value: bucket.value,
    status: formatBucketStatus(bucket),
    annotations: annotationCells?.[index] ?? "",
  }));
  const columns = buildMetaColumns(
    ["time", "value"],
    { value: series.meta.valueType },
    { value: series.meta.valueUnit },
  ).map((column, index) =>
    index === 0
      ? { ...column, header: "TIME (UTC)", shrinkable: false }
      : {
          ...column,
          value: (row: Record<string, unknown>) =>
            typeof row["value"] === "string"
              ? text(row["value"].replace(/\n/g, " "))
              : column.value(row),
        },
  );
  if (buckets.some((bucket) => bucket.incomplete)) {
    columns.push(...buildMetaColumns(["status"]));
  }
  if (annotationCells) {
    columns.push({
      header: "ANNOTATIONS",
      value: (row: Record<string, unknown>) => String(row["annotations"]),
    });
  }

  return formatTable(rows, columns);
}

/** The key under the charts: each marker number, with its time, type, and title. */
function formatAnnotationKey(
  annotations: readonly TimeseriesAnnotation[],
): string {
  const lines = annotations.map(
    (annotation, index) =>
      `${index + 1}. ${formatUtcTimestamp(Date.parse(annotation.startTimestamp))} UTC · ${annotationLabel(annotation)}`,
  );
  return renderMarkdown(`**Annotations**\n\n${lines.join("\n")}`);
}

/**
 * Render temporal buckets in UTC, with a table fallback for terminals or series
 * without graphics support. JSON and the original bucket values stay untouched.
 */
export function formatExploreTimeSeriesHuman(
  data: ExploreTimeSeriesData,
): string {
  const scope = data.project ? `${data.org}/${data.project}` : data.org;
  const details = [`Querying ${text(data.dataset)} in ${text(scope)}`];
  if (data.meta) {
    details.push(
      `Range (UTC): ${formatUtcTimestamp(data.meta.start)} to ${formatUtcTimestamp(data.meta.end)}`,
    );
  }

  const ingestion = data.meta?.ingestion;
  const ingestionDetails: string[] = [];
  const hasPendingIngestion = data.timeSeries.some((series) =>
    series.values.some(
      (bucket) =>
        bucket.incomplete && bucket.incompleteReason === "INGESTION_PENDING",
    ),
  );
  if (ingestion && (hasPendingIngestion || ingestion.status === "stalled")) {
    ingestionDetails.push(`Ingestion status: ${text(ingestion.status)}.`);
    if (ingestion.delaySeconds != null) {
      ingestionDetails.push(
        `Reported ingestion delay: ${formatDurationCompact(ingestion.delaySeconds)}.`,
      );
    }
  }

  const annotations = data.annotations ?? [];
  const series = data.timeSeries.map((item) => formatSeries(item, annotations));
  const sections = [
    renderMarkdown(details.join(" · ")),
    series.length === 0
      ? "No time series returned."
      : series.map((item) => item.output).join("\n\n"),
  ];
  if (annotations.length > 0 && series.some((item) => item.charted)) {
    sections.push(formatAnnotationKey(annotations));
  }
  if (data.annotationsTruncated) {
    sections.push(
      renderMarkdown(
        `Only the newest ${annotations.length} annotations in this window are shown.`,
      ),
    );
  }
  if (ingestionDetails.length > 0) {
    sections.push(renderMarkdown(ingestionDetails.join(" · ")));
  }
  return sections.join("\n\n");
}

/**
 * Omit human-only scope fields while preserving the API response. As with the
 * tabular Explore output, --fields projects each data row (here, each bucket),
 * leaving series identity and metadata available to interpret those values.
 */
export function jsonTransformExploreTimeSeries(
  data: ExploreTimeSeriesData,
  fields?: string[],
): unknown {
  const { org: _org, project: _project, ...response } = data;
  if (!fields?.length) {
    return response;
  }
  // --fields projects bucket values only; annotations keep their fields.
  return {
    ...response,
    timeSeries: response.timeSeries.map((series) => ({
      ...series,
      values: series.values.map((bucket) => filterFields(bucket, fields)),
    })),
  };
}
