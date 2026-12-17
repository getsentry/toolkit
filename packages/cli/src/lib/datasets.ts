/**
 * Explore datasets for `--dataset` flags: the user-facing names, their
 * aliases, and the API names they map to.
 */

import type { ListOrganizationEventsData } from "@sentry/api";
import { ValidationError } from "./errors.js";

/** Datasets the public `events/` and `events-timeseries/` endpoints accept. */
export type EventsDataset = ListOrganizationEventsData["query"]["dataset"];

const EVENTS_DATASETS: ReadonlySet<string> = new Set<EventsDataset>([
  "errors",
  "logs",
  "profile_functions",
  "spans",
  "tracemetrics",
  "uptime_results",
]);

/** Whether `dataset` is one the public Events endpoints accept. */
export function isEventsDataset(dataset: string): dataset is EventsDataset {
  return EVENTS_DATASETS.has(dataset);
}

/** API-level dataset names */
export type ExploreDataset =
  | "errors"
  | "spans"
  | "logs"
  | "tracemetrics"
  | "replays";

/** Canonical user-facing name for each API dataset */
const DISPLAY_NAMES: Partial<Record<string, string>> &
  Record<ExploreDataset, string> = {
  errors: "errors",
  spans: "spans",
  logs: "logs",
  tracemetrics: "metrics",
  replays: "replays",
};

/** Every accepted spelling (lowercase) → API dataset */
const ALIASES: Record<string, ExploreDataset> = {
  errors: "errors",
  error: "errors",
  spans: "spans",
  span: "spans",
  logs: "logs",
  log: "logs",
  metrics: "tracemetrics",
  metric: "tracemetrics",
  tracemetrics: "tracemetrics",
  replays: "replays",
  replay: "replays",
};

/**
 * User-facing name for an API dataset, e.g. `tracemetrics` to `metrics`.
 */
export function datasetDisplayName(dataset: string): string {
  return DISPLAY_NAMES[dataset] ?? dataset;
}

/** API datasets by their user-facing names, e.g. `spans, metrics`. */
export function datasetsLabel(datasets: readonly string[]): string {
  return datasets.map(datasetDisplayName).join(", ");
}

/**
 * Build a `--dataset` parser that accepts only `allowed` datasets, by their
 * user-facing names or aliases, and returns the API name.
 *
 * @param allowed - API datasets the command supports, in help order
 * @param passthrough - Extra lowercase values accepted and returned as-is
 *   (e.g. explore's legacy `transactions`)
 * @returns The parser, the user-facing names for help and errors, and
 *   the API dataset of each name and alias (lowercase), without the
 *   passthrough values
 */
export function buildDatasetParser<
  T extends ExploreDataset,
  P extends string = never,
>(
  allowed: readonly T[],
  passthrough: readonly P[] = [],
): {
  parse: (value: string) => T | P;
  names: readonly string[];
  aliases: Readonly<Record<string, T>>;
} {
  const names = allowed.map(datasetDisplayName);
  const aliases = Object.fromEntries(
    Object.entries(ALIASES).filter(([, dataset]) =>
      (allowed as readonly ExploreDataset[]).includes(dataset),
    ),
  ) as Record<string, T>;
  const parse = (value: string): T | P => {
    const lower = value.trim().toLowerCase();
    const resolved = ALIASES[lower];
    if (resolved && (allowed as readonly ExploreDataset[]).includes(resolved)) {
      return resolved as T;
    }
    if ((passthrough as readonly string[]).includes(lower)) {
      return lower as P;
    }
    throw new ValidationError(
      `Invalid dataset "${value}". Must be one of: ${names.join(", ")}`,
      "dataset",
    );
  };
  return { parse, names, aliases };
}
