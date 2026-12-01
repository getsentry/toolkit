/**
 * Flags shared by the upload commands (`sourcemap`, `debug-files upload`,
 * `react-native gradle`/`xcode`), so they define and parse them the same way.
 *
 * `sentry-cli/use-shared-upload-flags` rejects an inline `wait` or
 * `ignore-file` flag in a command; a command may override only `brief`.
 */

import { DEFAULT_UPLOAD_MAX_WAIT_MS } from "./api/sourcemaps.js";
import { parseFilePath } from "./completion-target.js";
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

/** `--wait[=seconds]`: wait for Sentry to process the upload. */
export const WAIT_FLAG = {
  kind: "parsed" as const,
  parse: parseWaitSeconds,
  brief:
    "Wait for the server to fully process the uploaded files, up to the " +
    "given seconds (default: 300, 0 = no limit)",
  placeholder: "seconds",
  optional: true as const,
  inlineOnly: true,
};

/** `--ignore-file <path>` (repeatable): gitignore-style exclude patterns. */
export const IGNORE_FILE_FLAG = {
  kind: "parsed" as const,
  parse: parseFilePath,
  brief: "Path to a file with gitignore-style patterns to exclude (repeatable)",
  optional: true as const,
  variadic: true as const,
};
