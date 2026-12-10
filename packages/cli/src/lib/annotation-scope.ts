/**
 * Annotation scopes to overlay on a chart, by dataset.
 *
 * `global` draws on every timeline, so it is always included. A dataset-specific
 * scope limits the rest to annotations meant for that dataset's charts; omitting
 * it would pull in annotations for other datasets.
 */

const DATASET_SCOPE: Record<string, string> = {
  errors: "errors",
  spans: "spans",
  logs: "logs",
  tracemetrics: "tracemetrics",
};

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
