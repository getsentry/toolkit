/**
 * The apps in a project's folders, for the error of a `sentry local run` that
 * finds nothing to start. They are a guess, so nothing here starts one.
 */

import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  detectDevCommand,
  readComposeWithoutApp,
} from "../../lib/dev-script.js";
import { shellQuote } from "../../lib/utils.js";
import { type NamedCommand, rootAppName } from "./process-names.js";

/** An app found in a folder. Its `command` runs in `directory`. */
export type SuggestedApp = Pick<NamedCommand, "name" | "command"> & {
  /** Relative to the project, with `/`. */
  directory: string;
  /** What was found, when it isn't the folder. */
  found?: string;
};

const MAX_APPS = 8;

/** Folders whose own folders are looked at too. */
const APP_PARENTS = ["", "apps", "services"];

/** Words in the name of a folder that holds no app of the project. */
const NO_APP_RE =
  /^[._]|(?:^|[-_.])(?:build|demos?|dist|docs?|e2e|examples?|fixtures?|node_modules|samples?|templates?|tests?|vendor|venv)(?:$|[-_.])/i;

/**
 * What the shell that starts an app reads as one plain word: `cmd` on Windows,
 * which knows no single quotes, and a POSIX shell elsewhere.
 */
const PLAIN_WORD_RE =
  process.platform === "win32" ? /^[\w./:=@()\\-]+$/ : /^[\w./:=@-]+$/;

/** A folder that every shell someone pastes into reads as it is. */
const PLAIN_FOLDER_RE = /^[\w./-]+$/;

const quoteWord = (word: string): string =>
  PLAIN_WORD_RE.test(word) ? word : shellQuote(word);

/** The folders to look in, the project's own first. */
async function candidateFolders(root: string): Promise<string[]> {
  const folders = await Promise.all(
    APP_PARENTS.map(async (parent) => {
      const path = join(root, parent);
      const entries = existsSync(path)
        ? await readdir(path, { withFileTypes: true })
        : [];
      return entries
        .filter((entry) => entry.isDirectory() && !NO_APP_RE.test(entry.name))
        .map(({ name }) => (parent ? `${parent}/${name}` : name))
        .sort();
    }),
  );
  return folders.flat();
}

/**
 * Find the apps in a project's folders, up to {@link MAX_APPS}, and with them
 * the Compose file next to those folders that starts their databases.
 */
export async function findSuggestedApps(root: string): Promise<SuggestedApp[]> {
  const apps: SuggestedApp[] = [];
  for (const directory of await candidateFolders(root)) {
    if (apps.length === MAX_APPS) break;
    const cwd = join(root, directory);
    // A Python package, which starts from the folder it is in.
    if (existsSync(join(cwd, "__init__.py"))) continue;
    // Without the shell's VIRTUAL_ENV and FLASK_APP, which are for one app.
    // oxlint-disable-next-line no-await-in-loop -- stops at the first few
    const found = await detectDevCommand(cwd, { env: {} });
    if (!found) continue;
    const [program = "", ...args] = found.args;
    const words = found.script
      ? ["npm", "run", found.script]
      : // The Python of the app's own virtualenv.
        [program.startsWith(cwd) ? relative(cwd, program) : program, ...args];
    const [short = "", long = ""] = [
      directory.split("/").at(-1) ?? "",
      directory,
    ].map((name) => name.replace(/[^\w-]+/g, "-"));
    const isTaken = (name: string) => apps.some((app) => app.name === name);
    apps.push({
      name: [short, long].find((name) => !isTaken(name)) ?? `${long}-2`,
      command: words.map(quoteWord).join(" "),
      directory,
    });
  }
  const compose =
    apps.length > 0 && (await readComposeWithoutApp(root, process.env));
  if (compose) {
    const isTaken = apps.some(({ name }) => name === "containers");
    apps.push({
      name: isTaken ? "docker-compose" : "containers",
      command: "docker compose up",
      directory: ".",
      found: `${compose.filename} (${compose.services.join(", ")})`,
    });
  }
  return apps;
}

/** The `--app` options that start the apps of `root`, to paste in a shell. */
export function appOptions(
  apps: readonly SuggestedApp[],
  root: string,
): string {
  return apps
    .map(({ name, command, directory }) => {
      if (directory === ".") {
        const suffix = existsSync(join(root, name)) ? "@root" : "";
        return `--app ${name}${suffix}=${shellQuote(command)}`;
      }
      const app = `--app ${name}=${shellQuote(command)}`;
      // `--app` finds a folder with the app's name itself.
      if (directory === name && name !== rootAppName(root)) return app;
      const folder = PLAIN_FOLDER_RE.test(directory)
        ? directory
        : shellQuote(directory);
      return `${app} --app-cwd ${name}=${folder}`;
    })
    .join(" ");
}
