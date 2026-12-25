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
import { basename, resolve } from "node:path";
import { ValidationError } from "../../lib/errors.js";
import type { Dependency } from "./process-dependencies.js";
import type { ReadinessProbe } from "./readiness-probe.js";

/** Ends the name of an `--app` that runs in the run's own directory. */
const ROOT = "@root";

/**
 * An `--app` value: a name of letters, digits, `_`, or `-`, then `=` and the
 * command. The first `=` ends the name, so `web=FOO=1 npm start` runs
 * `FOO=1 npm start`. The name can end with, or be, `@root`.
 */
const APP_FLAG_RE = /^([A-Za-z0-9_-]+(?:@root)?|@root)=\s*(\S[\s\S]*)$/;

/** An `--app-cwd` value: the name of an app, then `=` and its folder. */
const APP_CWD_FLAG_RE = /^([A-Za-z0-9_-]+)=(.+)$/;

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
  return {
    // A bare `@root` keeps its name until its directory is known.
    name: name === ROOT ? ROOT : name.replace(ROOT, ""),
    command: command.trim(),
    ...(name.endsWith(ROOT) && { cwd: "." }),
  };
}

/** The folder of one app, from `--app-cwd name=folder`. */
export type AppFolder = { name: string; folder: string };

/** Parse one `--app-cwd name=folder` value. */
export function parseAppCwdFlag(value: string): AppFolder {
  const [, name, folder] = APP_CWD_FLAG_RE.exec(value.trim()) ?? [];
  if (!(name && folder)) {
    throw new ValidationError(
      `Write --app-cwd as name=folder, as in --app-cwd api=services/api; got '${value}'.`,
      "app-cwd",
    );
  }
  return { name, folder };
}

const isDirectory = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/**
 * The `--app` commands of a run. Two with one name are an error, since
 * `local session restart` could not tell them apart.
 */
function checkAppNames(apps: readonly NamedCommand[]): readonly NamedCommand[] {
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

/** The name of an app that runs in `cwd`, when it has no other. */
export const rootAppName = (cwd: string): string =>
  basename(cwd).replace(/[^\w-]+/g, "-") || "root";

/**
 * Give each app the directory it runs in: its `--app-cwd`, or else the folder
 * in `cwd` that has its name, or else `cwd` itself. An app with `@root`, or
 * with the name of `cwd`, always runs in `cwd`: a folder often has one of the
 * same name in it, such as a Django project.
 */
export function placeApps(
  apps: readonly NamedCommand[],
  folders: readonly AppFolder[],
  cwd: string,
): readonly NamedCommand[] {
  const rootName = rootAppName(cwd);
  const given = new Map<string, string>();
  for (const { name, folder } of folders) {
    if (!apps.some((app) => app.name === name)) {
      throw new ValidationError(
        `--app-cwd names "${name}", but no --app has that name.`,
        "app-cwd",
      );
    }
    if (given.has(name) || apps.some((app) => app.name === name && app.cwd)) {
      throw new ValidationError(
        `"${name}" has two folders. Give it one --app-cwd, and no ${ROOT} with it.`,
        "app-cwd",
      );
    }
    const path = resolve(cwd, folder);
    if (!isDirectory(path)) {
      throw new ValidationError(
        `--app-cwd ${name}=${folder}: ${path} is not a directory.`,
        "app-cwd",
      );
    }
    given.set(name, path);
  }
  return checkAppNames(
    apps.map((app) => {
      const own = resolve(cwd, app.name);
      const isInRoot = app.cwd || app.name === rootName || !isDirectory(own);
      return {
        ...app,
        name: app.name === ROOT ? rootName : app.name,
        cwd: given.get(app.name) ?? (isInRoot ? cwd : own),
      };
    }),
  );
}
