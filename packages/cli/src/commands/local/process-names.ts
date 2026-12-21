/**
 * Names for the processes of a `sentry local run`.
 *
 * `--app web='npm run dev'` names its process `web`. Quoted commands after
 * `--` take their position, `1`, `2`, ..., so they keep their names across
 * runs of the same command line. `local process restart` and `wait` find a
 * process by this name, the daemon takes a process's envelopes on a URL that
 * ends with it, and captured output carries it as `service.name`.
 */

import { ValidationError } from "../../lib/errors.js";

/**
 * An `--app` value: a name of letters, digits, `_`, or `-`, then `=` and the
 * command. The first `=` ends the name, so `web=FOO=1 npm start` runs
 * `FOO=1 npm start`.
 */
const APP_FLAG_RE = /^([A-Za-z0-9_-]+)=\s*(\S[\s\S]*)$/;

/** The name of a run's only command when it has no `--app` name. */
export const SINGLE_COMMAND_NAME = "1";

/** One process of a run: its name and its shell command line. */
export type NamedCommand = { name: string; command: string };

/** Parse one `--app name=command` value. */
export function parseAppFlag(value: string): NamedCommand {
  const [, name, command] = APP_FLAG_RE.exec(value.trim()) ?? [];
  if (!(name && command)) {
    throw new ValidationError(
      `Write --app as name=command, as in --app web='npm run dev'; got '${value}'.`,
      "app",
    );
  }
  return { name, command: command.trim() };
}

/**
 * The `--app` commands of a run. Two with one name are an error, since
 * `local process restart` could not tell them apart.
 */
export function checkAppNames(
  apps: readonly NamedCommand[],
): readonly NamedCommand[] {
  const seen = new Set<string>();
  for (const { name } of apps) {
    if (seen.has(name)) {
      throw new ValidationError(
        `Two --app commands are named "${name}". Give each its own name.`,
        "app",
      );
    }
    seen.add(name);
  }
  return apps;
}
