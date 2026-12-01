/**
 * `--wait[=seconds]` for upload commands that poll Sentry processing, shared
 * so `sourcemap upload` and `debug-files upload` read it the same way.
 */

import { DEFAULT_UPLOAD_MAX_WAIT_MS } from "./api/sourcemaps.js";
import { ValidationError } from "./errors.js";

/**
 * Parse `--wait[=seconds]` into a wait limit in seconds.
 *
 * Bare `--wait` parses `""` and keeps the default limit. `0` means no limit.
 */
export function parseWaitSeconds(input: string): number {
  if (input === "") {
    return DEFAULT_UPLOAD_MAX_WAIT_MS / 1000;
  }
  const seconds = Number(input);
  if (!Number.isInteger(seconds) || seconds < 0) {
    throw new ValidationError(
      `--wait takes a whole number of seconds (got "${input}"). Use --wait=0 to wait with no limit.`,
      "wait",
    );
  }
  return seconds;
}

/**
 * Convert a `--wait` value to a wait limit in milliseconds.
 *
 * SDK callers may pass the string form, which Stricli has not parsed.
 * `undefined` keeps the default limit; `0` means no limit.
 */
export function waitLimitMs(wait: number | string | undefined): number {
  const seconds = typeof wait === "string" ? parseWaitSeconds(wait) : wait;
  if (seconds === undefined) {
    return DEFAULT_UPLOAD_MAX_WAIT_MS;
  }
  return seconds === 0 ? Number.POSITIVE_INFINITY : seconds * 1000;
}
