/**
 * The shared `--time-series` flag and its interval selection, for commands
 * that query Sentry time series, such as the `<noun> explore` commands and `event analytics`.
 */

import { textParser } from "./completion-target.js";
import { ValidationError } from "./errors.js";
import { type TimeRangeApiParams, timeRangeToSeconds } from "./time-range.js";

/** Supported intervals in increasing duration order, with durations in seconds. */
const INTERVAL_SECONDS = {
  "15s": 15,
  "30s": 30,
  "1m": 60,
  "2m": 120,
  "5m": 300,
  "10m": 600,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "3h": 10_800,
  "4h": 14_400,
  "6h": 21_600,
  "12h": 43_200,
  "1d": 86_400,
} as const;

/** Explore UI's minimum interval ladder, in descending range duration. */
const DEFAULT_INTERVALS: readonly [number, keyof typeof INTERVAL_SECONDS][] = [
  [30 * 86_400, "3h"],
  [14 * 86_400, "1h"],
  [4 * 86_400, "30m"],
  [48 * 3600, "10m"],
  [12 * 3600, "5m"],
  [60, "1m"],
  [30, "30s"],
  [15, "15s"],
];

/** Bucket constraints of one Sentry time-series endpoint. */
export type TimeSeriesLimits = {
  /** Smallest bucket the endpoint accepts, in seconds. */
  readonly minIntervalSeconds: number;
  /** Most buckets one query may span. */
  readonly maxBuckets: number;
};

/**
 * Limits of the events-timeseries endpoint behind the `<noun> explore` commands: Sentry's
 * ungrouped timeseries query budget, which includes boundary buckets.
 */
const EVENTS_TIME_SERIES_LIMITS: TimeSeriesLimits = {
  minIntervalSeconds: 15,
  maxBuckets: 10_100,
};

/** Validate an explicit bucket duration without silently changing it. */
export function parseTimeSeriesInterval(
  value: string,
): keyof typeof INTERVAL_SECONDS {
  if (!Object.hasOwn(INTERVAL_SECONDS, value)) {
    throw new ValidationError(
      `Invalid interval "${value}". Use auto or one of: ${Object.keys(INTERVAL_SECONDS).join(", ")}.`,
      "time-series",
    );
  }
  return value as keyof typeof INTERVAL_SECONDS;
}

/**
 * Select a valid interval for a resolved API time range. The caller uses
 * timeRangeToApiParams first so open-ended periods have the same boundaries
 * for interval selection and the actual request.
 */
export function resolveTimeSeriesInterval(
  params: TimeRangeApiParams,
  interval?: string,
  limits: TimeSeriesLimits = EVENTS_TIME_SERIES_LIMITS,
): string {
  const { minIntervalSeconds, maxBuckets } = limits;
  const seconds = timeRangeToSeconds(
    params.statsPeriod
      ? { type: "relative", period: params.statsPeriod }
      : { type: "absolute", start: params.start, end: params.end },
  );
  if (seconds === undefined || seconds < minIntervalSeconds) {
    throw new ValidationError(
      `Time series require a time range of at least ${minIntervalSeconds} seconds. Use --period with a positive duration or date range.`,
      "period",
    );
  }

  const defaultInterval =
    DEFAULT_INTERVALS.find(([minimum]) => seconds >= minimum)?.[1] ?? "15s";
  const selected =
    interval ??
    Object.entries(INTERVAL_SECONDS).find(
      ([, duration]) =>
        duration >= INTERVAL_SECONDS[defaultInterval] &&
        duration >= minIntervalSeconds &&
        Math.ceil(seconds / duration) <= maxBuckets,
    )?.[0] ??
    "1d";
  const intervalSeconds = INTERVAL_SECONDS[parseTimeSeriesInterval(selected)];
  if (intervalSeconds < minIntervalSeconds) {
    throw new ValidationError(
      `Interval ${selected} is shorter than this query supports. Use a --time-series interval of at least ${minIntervalSeconds} seconds.`,
      "time-series",
    );
  }
  if (intervalSeconds > seconds) {
    throw new ValidationError(
      `Interval ${selected} is longer than the requested period. Use a smaller --time-series interval or a wider --period.`,
      "time-series",
    );
  }
  if (Math.ceil(seconds / intervalSeconds) > maxBuckets) {
    throw new ValidationError(
      `Interval ${selected} produces too many time buckets. Use a larger --time-series interval or a shorter --period.`,
      "time-series",
    );
  }
  return selected;
}

/** Parse a `--time-series` value: `auto` (or no value), or a bucket duration. */
function parseTimeSeriesFlag(value: string): string {
  return value === "" || value === "auto"
    ? "auto"
    : parseTimeSeriesInterval(value);
}

/**
 * The `--time-series [auto|interval]` flag shared by time-series commands.
 * Pass its value through {@link timeSeriesFlagInterval} to
 * {@link resolveTimeSeriesInterval}.
 *
 * @example
 * ```ts
 * flags: { ..., "time-series": TIME_SERIES_FLAG },
 * aliases: { ...TIME_SERIES_ALIASES },
 * ```
 */
export const TIME_SERIES_FLAG = {
  kind: "parsed" as const,
  parse: textParser(parseTimeSeriesFlag),
  placeholder: "auto|interval",
  brief:
    "Query time series (default: auto; optional bucket duration, e.g., 15m)",
  optional: true as const,
  inferEmpty: true as const,
};

/** Alias map for the `--time-series` flag: `-b` → `--time-series`. */
export const TIME_SERIES_ALIASES = { b: "time-series" } as const;

/** The explicit interval of a `--time-series` value; `undefined` for `auto`. */
export function timeSeriesFlagInterval(value: string): string | undefined {
  return value === "auto" ? undefined : value;
}
