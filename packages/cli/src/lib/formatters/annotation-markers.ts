/**
 * Place timeseries annotations on chart buckets, and write the numbered key
 * that the chart markers refer to. Charts number annotations by their index in
 * one oldest-first list, so every chart and the key share the same numbers.
 */

import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import type { TimeseriesAnnotation } from "../api/timeseries-annotations.js";
import type { ChartMarker } from "./chart-presentation.js";
import { formatUtcTimestamp } from "./time-utils.js";

/**
 * Index of the bucket each annotation starts in: the last bucket that starts
 * at or before it. A range that began before the window lands in the first.
 *
 * @param bucketStarts - Bucket start times in epoch milliseconds, ascending
 */
export function annotationBuckets(
  bucketStarts: readonly number[],
  annotations: readonly TimeseriesAnnotation[],
): number[] {
  return annotations.map((annotation) => {
    const time = Date.parse(annotation.startTimestamp);
    return Math.max(
      0,
      bucketStarts.findLastIndex((start) => start <= time),
    );
  });
}

/**
 * One chart marker per bucket that has annotations, labeled with their key
 * numbers. Annotations are oldest first, so a bucket's numbers are consecutive.
 */
export function chartMarkers(buckets: readonly number[]): ChartMarker[] {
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

/** Inline markdown naming one annotation: its type and title. */
export function annotationLabel(annotation: TimeseriesAnnotation): string {
  return `${inlineCode(annotation.annotationType)} ${text(annotation.title)}`;
}

/** Note for a capped annotation list: only the newest `count` are drawn. */
export function annotationsTruncatedNote(count: number): string {
  return `Only the newest ${count} annotations in this window are shown.`;
}

/**
 * Markdown for the key under the charts: each marker number, with its time,
 * type, and title, plus a note when older annotations were left out.
 */
export function formatAnnotationKey(
  annotations: readonly TimeseriesAnnotation[],
  truncated: boolean,
): string {
  const lines = annotations.map(
    (annotation, index) =>
      `${index + 1}. ${formatUtcTimestamp(Date.parse(annotation.startTimestamp))} UTC · ${annotationLabel(annotation)}`,
  );
  const note = truncated
    ? `\n\n${annotationsTruncatedNote(annotations.length)}`
    : "";
  return `**Annotations**\n\n${lines.join("\n")}${note}`;
}
