/**
 * Names for the processes of a `sentry local run`.
 *
 * `--app web='npm run dev'` names its process `web`, and a process-compose
 * file names each of its own (see `process-compose.ts`). Quoted commands after
 * `--` take their position, `1`, `2`, ..., so they keep their names across
 * runs of the same command line. `local session restart` finds a
 * process by this name, the daemon takes a process's envelopes on a URL that
 * ends with it, and captured output carries it as `service.name`.
 */

import { statSync } from "node:fs";
import { resolve } from "node:path";
import { ValidationError } from "../../lib/errors.js";
import type { Dependency } from "./process-dependencies.js";
import type { ReadinessProbe } from "./readiness-probe.js";

/**
 * An `--app` value: a name of letters, digits, `_`, or `-`, then `=` and the
 * command. The first `=` ends the name, so `web=FOO=1 npm start` runs
 * `FOO=1 npm start`.
 */
const APP_FLAG_RE = /^([A-Za-z0-9_-]+)=\s*(\S[\s\S]*)$/;

/** A plain `cd <folder> && ` in front of a command. */
const CD_RE = /^cd ([\w./@-]+) && (?=\S)/;

/** The name of a run's only command when it has no `--app` name. */
export const SINGLE_COMMAND_NAME = "1";

/**
 * One process of a run: its name and its shell command line. A
 * process-compose file also sets the optional fields; `--app` leaves them out.
 */
export type NamedCommand = {
  name: string;
  command: string;
  /** Where it runs, when not in the run's directory. */
  cwd?: string;
  /** Its own env vars, over the ones the CLI has. */
  env?: Record<string, string>;
  /** The dotenv file its DSN comes from, which the run's DSN beats. */
  dsnFile?: string | undefined;
  /** The shell that runs it, when not the platform's. */
  shell?: string | undefined;
  /** Which of its exits stop the other processes. Defaults to `always`. */
  endsRun?: "always" | "failure" | "never" | undefined;
  /** What other processes must do before it starts. */
  dependsOn?: readonly Dependency[];
  /** Tells when it is ready, and stops it when it is not. */
  readinessProbe?: ReadinessProbe | undefined;
  /** Exit codes that count as success, next to 0. */
  successExitCodes?: readonly number[];
};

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
 * Take the folder of `cd api && <command>` as the directory of the app, so its
 * language and dotenv files are the ones that decide its environment.
 */
export function inOwnFolder(app: NamedCommand, cwd: string): NamedCommand {
  const [prefix = "", folder = ""] = CD_RE.exec(app.command) ?? [];
  const path = resolve(cwd, folder);
  // Without the folder, the shell gives the error.
  return folder && statSync(path, { throwIfNoEntry: false })?.isDirectory()
    ? { ...app, command: app.command.slice(prefix.length), cwd: path }
    : app;
}

/**
 * The `--app` commands of a run. Two with one name are an error, since
 * `local session restart` could not tell them apart.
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
