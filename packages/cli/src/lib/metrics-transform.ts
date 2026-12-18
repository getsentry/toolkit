/**
 * Tracemetrics aggregate construction from simple metric names.
 *
 * Transforms user-friendly metric names (e.g., `llm.token_usage`) into the
 * four-part tracemetrics format required by the Sentry Events API when
 * querying `dataset=tracemetrics`: `aggregation(value,name,type,unit)`.
 */

import { parseSingleFunction } from "@sentry/toolkit-core/events-fields";
import type { MetricMeta } from "./api/explore.js";
import { sentry } from "./app-identity.js";
import { ResolutionError, ValidationError } from "./errors.js";
import { fuzzyMatch } from "./fuzzy.js";
import { shellQuote } from "./utils.js";

/** Valid tracemetrics aggregation functions. */
export const VALID_AGGS = new Set([
  "sum",
  "avg",
  "count",
  "min",
  "max",
  "p50",
  "p75",
  "p90",
  "p95",
  "p99",
  "count_unique",
]);

/**
 * Split a `--metric` value, `name` or `agg(name)` in the aggregate syntax of
 * `--field`, into its aggregation and metric name. The call is read by
 * toolkit-core's Discover field parser, not a pattern of its own.
 *
 * @throws {ValidationError} when the call does not hold exactly one metric name
 */
export function parseMetricAggregate(value: string): {
  agg: string | undefined;
  name: string;
} {
  const call = parseSingleFunction(value);
  if (!call) {
    return { agg: undefined, name: value };
  }
  const [name, ...rest] = call.arguments;
  if (!name || rest.length > 0 || call.filter !== undefined) {
    throw new ValidationError(
      `A metric aggregation takes one metric name, as in "${call.name}(<metric>)". ` +
        "Pass a full tracemetrics aggregate with --field instead.",
      "metric",
    );
  }
  return { agg: call.name, name };
}

/** Build a tracemetrics aggregate string from parts. */
export function makeTracemetricsAggregate(
  agg: string,
  name: string,
  type: string,
  unit: string,
): string {
  return `${agg}(value,${name},${type},${unit})`;
}

/**
 * Resolve a simple metric name against discovered metadata and build
 * the tracemetrics aggregate field.
 *
 * @throws {ResolutionError} when the metric name isn't found
 */
export function resolveMetricField(
  metricName: string,
  agg: string,
  metrics: MetricMeta[],
): string {
  if (!VALID_AGGS.has(agg)) {
    throw new ResolutionError(
      `Aggregation '${agg}'`,
      `not recognized. Valid aggregations: ${[...VALID_AGGS].join(", ")}`,
      sentry`metric explore my-org/ ${shellQuote(`sum(${metricName})`)}`,
    );
  }

  const match = metrics.find((m) => m.name === metricName);
  if (!match) {
    const candidateNames = [
      ...new Set(metrics.map((m) => m.name).filter((n) => n.length > 0)),
    ];
    const suggestions = fuzzyMatch(metricName, candidateNames, {
      maxResults: 5,
    });

    throw new ResolutionError(
      `Metric '${metricName}'`,
      "not found in this project",
      sentry`metric explore my-org/ ${shellQuote(metricName)} --period 7d`,
      suggestions.length > 0
        ? [`Similar metrics: ${suggestions.join(", ")}`]
        : ["Use a wider --period to search for older metrics"],
    );
  }

  return makeTracemetricsAggregate(agg, match.name, match.type, match.unit);
}
