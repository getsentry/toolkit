/**
 * Timeseries annotations drawn on charts: which scopes a chart asks for, and
 * one fetch of the newest annotations in its window.
 *
 * `global` draws on every timeline, so it is always included. A dataset-specific
 * scope limits the rest to annotations meant for that dataset's charts; omitting
 * it would pull in annotations for other datasets.
 */

import {
  listTimeseriesAnnotations,
  type TimeseriesAnnotation,
  type TimeseriesAnnotationListOptions,
} from "./api-client.js";
import { ApiError } from "./errors.js";

const DATASET_SCOPE: Record<string, string> = {
  errors: "errors",
  spans: "spans",
  logs: "logs",
  tracemetrics: "tracemetrics",
};

/** Cap on drawn annotations; a crowded window is still readable, not paged. */
const ANNOTATION_OVERLAY_LIMIT = 100;

/** Scopes for one dataset: its own scope plus `global`. */
export function annotationScopesForDataset(dataset: string): string[] {
  const scope = DATASET_SCOPE[dataset];
  return scope ? [scope, "global"] : ["global"];
}

/**
 * Scopes for a set of datasets, such as a dashboard's widgets: `global` plus
 * each dataset's own scope, deduplicated. Empty input returns just `global`.
 */
export function annotationScopesForDatasets(
  datasets: Iterable<string>,
): string[] {
  const scopes = new Set<string>(["global"]);
  for (const dataset of datasets) {
    const scope = DATASET_SCOPE[dataset];
    if (scope) {
      scopes.add(scope);
    }
  }
  return [...scopes];
}

/** Annotations for a chart window, oldest first, and whether older ones were cut. */
export type AnnotationOverlay = {
  annotations: TimeseriesAnnotation[];
  annotationsTruncated: boolean;
};

/**
 * Fetch the newest annotations in a chart window. Resolves to undefined when
 * the endpoint 404s, as it does for an organization without the annotations
 * feature or an older self-hosted install, so the chart still renders.
 */
export async function fetchAnnotationOverlay(
  org: string,
  options: Omit<TimeseriesAnnotationListOptions, "limit">,
): Promise<AnnotationOverlay | undefined> {
  try {
    const page = await listTimeseriesAnnotations(org, {
      ...options,
      limit: ANNOTATION_OVERLAY_LIMIT,
    });
    return {
      annotations: page.data.toReversed(),
      annotationsTruncated: page.nextCursor !== undefined,
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return;
    }
    throw error;
  }
}
