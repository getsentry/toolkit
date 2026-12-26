/**
 * Sentry stats period and interval strings, such as `24h` or `7d`, shared by
 * the CLI and the MCP server.
 */

/** Seconds per unit in a stats period string. */
export const STATS_PERIOD_UNIT_SECONDS: Readonly<Record<string, number>> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86_400,
  w: 604_800,
};

export const ONE_DAY_SECONDS = 86_400;

const STATS_PERIOD_PATTERN = /^(\d+)([smhdw])$/;
const STATS_INTERVAL_PATTERN = /^(\d+)([smhdw]?)$/;

/** Parse a stats period string into seconds, or `undefined` if it is not one. */
export function statsPeriodToSeconds(period: string): number | undefined {
  return parseSeconds(STATS_PERIOD_PATTERN, period);
}

/**
 * Parse a stats `interval` the way Sentry does (`^(\d+)([hdmsw]?)$`): a bare
 * number is seconds. Returns `undefined` if it is not an interval.
 */
export function statsIntervalToSeconds(interval: string): number | undefined {
  return parseSeconds(STATS_INTERVAL_PATTERN, interval);
}

/** Most buckets one Outcomes time series may have (`MAX_POINTS`). */
export const OUTCOMES_MAX_BUCKETS = 1000;

/**
 * Parse a bucket size for Sentry's Outcomes queries, such as the
 * `events-dropped` endpoint, into seconds. Returns `undefined` for a size
 * Outcomes rejects: not a whole number of minutes, longer than one day, or
 * not dividing one day evenly (`get_constrained_date_range` in
 * src/sentry/snuba/sessions_v2.py).
 */
export function outcomesIntervalToSeconds(
  interval: string,
): number | undefined {
  const seconds = statsIntervalToSeconds(interval);
  if (
    seconds === undefined ||
    seconds <= 0 ||
    seconds % 60 !== 0 ||
    ONE_DAY_SECONDS % seconds !== 0
  ) {
    return undefined;
  }
  return seconds;
}

function parseSeconds(pattern: RegExp, value: string): number | undefined {
  const match = pattern.exec(value);
  if (!match) {
    return undefined;
  }
  const unit = match[2] || "s";
  const unitSeconds = Object.hasOwn(STATS_PERIOD_UNIT_SECONDS, unit)
    ? STATS_PERIOD_UNIT_SECONDS[unit]
    : undefined;
  if (unitSeconds === undefined) {
    return undefined;
  }
  const amount = Number(match[1]);
  const seconds = amount * unitSeconds;
  if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(seconds)) {
    return undefined;
  }
  return seconds;
}
