/**
 * Cross-platform executable lookup utility.
 *
 * Provides a `whichSync` function that finds an executable in the system PATH,
 * replacing direct `Bun.which()` calls so the same code works under both
 * Bun and the Node.js npm distribution.
 */

import { execFileSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

/** Matches CRLF or LF line endings. Used to split `where.exe` output on Windows. */
const NEWLINE_RE = /\r?\n/;

function isExecutableFile(candidate: string): boolean {
  const stats = statSync(candidate, { throwIfNoEntry: false });
  if (!stats?.isFile()) {
    return false;
  }
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- accessSync throws EACCES/ENOENT when the file is not executable; false is the intended predicate result.
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function whichUnix(
  command: string,
  pathEnv: string | undefined,
): string | null {
  if (command.includes("/")) {
    return isExecutableFile(command) ? resolve(command) : null;
  }
  if (!pathEnv) {
    return null;
  }
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = join(dir, command);
    if (isExecutableFile(candidate)) {
      return resolve(candidate);
    }
  }
  return null;
}

/**
 * Synchronously find the full path to a command in the system PATH.
 *
 * On Unix, searches the directories in `PATH` directly using `node:fs`
 * (avoiding shell subprocesses, shell builtins like `cd`/`echo`, and
 * option-parsing quirks for dash-prefixed names). On Windows, uses
 * `where.exe` via `execFileSync` (no shell).
 *
 * Returns the first match or `null` when the command is not found.
 *
 * @param command - The executable name to look up
 * @param opts - Optional overrides; set `PATH` to search a custom path string
 * @returns Absolute path to the executable, or `null` if not found
 */
export function whichSync(
  command: string,
  opts?: { PATH?: string | undefined },
): string | null {
  if (!command) {
    return null;
  }

  if (process.platform !== "win32") {
    const pathEnv = opts?.PATH !== undefined ? opts.PATH : process.env["PATH"];
    return whichUnix(command, pathEnv);
  }

  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    // If a custom PATH is provided, override it in the subprocess env.
    // Use !== undefined (not truthy) so empty-string PATH is respected.
    const env =
      opts?.PATH !== undefined
        ? { ...process.env, PATH: opts.PATH }
        : undefined;

    // execFileSync bypasses the shell entirely — no injection risk
    const stdout = execFileSync("where.exe", [command], {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "ignore"],
      env,
    });

    return stdout.trim().split(NEWLINE_RE)[0] || null;
  } catch {
    return null;
  }
}
