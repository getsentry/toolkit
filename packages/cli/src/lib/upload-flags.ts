/**
 * Flags shared by the upload commands (`sourcemap`, `debug-files upload`,
 * `react-native gradle`/`xcode`), so they define and parse them the same way.
 *
 * `sentry-cli/use-shared-upload-flags` rejects an inline `wait`, `no-wait`,
 * `ignore-file`, `ext` or `ignore` flag in a command; a command may override
 * only `brief`.
 */

import { DEFAULT_UPLOAD_MAX_WAIT_MS } from "./api/sourcemaps.js";
import { isCi } from "./ci.js";
import {
  choiceListParser,
  parseFilePath,
  parseText,
} from "./completion-target.js";
import { ValidationError } from "./errors.js";
import { DEFAULT_EXTENSIONS } from "./sourcemap/inject.js";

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

/**
 * Resolve `--wait`/`--no-wait` into whether to wait and for how long.
 *
 * CI must fail when Sentry rejects the upload, so it waits there by default.
 */
export function resolveUploadWait(
  flags: { wait?: number | string; "no-wait"?: boolean },
  env: NodeJS.ProcessEnv,
): { wait: boolean; maxWaitMs: number } {
  if (flags.wait !== undefined && flags["no-wait"]) {
    throw new ValidationError(
      "--wait and --no-wait cannot be used together.",
      "wait",
    );
  }
  const wait = flags["no-wait"] ? false : flags.wait !== undefined || isCi(env);
  return { wait, maxWaitMs: waitLimitMs(flags.wait) };
}

/** `--wait[=seconds]`: wait for Sentry to process the upload. */
export const WAIT_FLAG = {
  kind: "parsed" as const,
  parse: parseWaitSeconds,
  brief:
    "Wait for the server to fully process the uploaded files, up to the " +
    "given seconds (default: 300, 0 = no limit; on in CI)",
  placeholder: "seconds",
  optional: true as const,
  inlineOnly: true,
};

/** `--no-wait`: skip the CI-default wait. */
export const NO_WAIT_FLAG = {
  kind: "boolean" as const,
  brief: "Exit once Sentry accepts the upload, even in CI",
  optional: true as const,
  default: false,
};

/** `--ignore-file <path>` (repeatable): gitignore-style exclude patterns. */
export const IGNORE_FILE_FLAG = {
  kind: "parsed" as const,
  parse: parseFilePath,
  brief: "Path to a file with gitignore-style patterns to exclude (repeatable)",
  optional: true as const,
  variadic: true as const,
};

/** `--ext <ext>` (repeatable or comma-separated): file extensions to process. */
export const EXT_FLAG = {
  kind: "parsed" as const,
  parse: choiceListParser([...DEFAULT_EXTENSIONS]),
  brief:
    "File extensions to process, repeatable or comma-separated (default: .js,.cjs,.mjs)",
  optional: true as const,
  variadic: true as const,
};

/** `--ignore <glob>` (repeatable or comma-separated): gitignore-style exclude patterns. */
export const IGNORE_FLAG = {
  kind: "parsed" as const,
  parse: parseText,
  brief:
    "Glob patterns to exclude (gitignore-style), repeatable or comma-separated",
  optional: true as const,
  variadic: true as const,
};

/**
 * Split the values of {@link EXT_FLAG} or {@link IGNORE_FLAG}, which may be
 * repeated (as in v3) and comma-separated: `--ext .js --ext .mjs,.cjs`.
 */
export function splitListFlag(
  values: readonly string[] | undefined,
): string[] | undefined {
  return values?.flatMap((value) => value.split(",")).map((v) => v.trim());
}
