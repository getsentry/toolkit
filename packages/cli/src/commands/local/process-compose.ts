/**
 * Read a process-compose file as the named processes of a `sentry local run`,
 * the same {@link NamedCommand}s that `--app` gives.
 *
 * Follows process-compose's own loader (https://github.com/F1bonacc1/process-compose).
 * No field is dropped without a word: one that changes what starts, or when,
 * is an error when it isn't supported, and any other one is a warning.
 */

import { existsSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { detectFromEnv } from "../../lib/dsn/env.js";
import { ValidationError } from "../../lib/errors.js";
import { isMapping } from "../../lib/utils.js";
import {
  DEPENDENCY_CONDITIONS,
  type Dependency,
  findCycle,
} from "./process-dependencies.js";
import type { NamedCommand } from "./process-names.js";
import type { ReadinessProbe } from "./readiness-probe.js";
import type { SuggestedApp } from "./suggested-apps.js";

/**
 * Its default file names, in its order. It also reads `compose.yml` and
 * `compose.yaml`, which are Docker Compose files here.
 */
const FILENAMES = ["process-compose.yml", "process-compose.yaml"];
const OVERRIDE_FILENAMES = [
  "process-compose.override.yml",
  "process-compose.override.yaml",
];

/** Set in each process, by process-compose and here. */
const PROCESS_NAME_ENV = "PC_PROC_NAME";

/** Which fields are read or need no word, and which stop the run. */
type FieldRules = { quiet: ReadonlySet<string>; errors: readonly string[] };

const PROJECT_FIELDS: FieldRules = {
  quiet: new Set([
    "disable_env_expansion",
    "disable_stderr_color",
    "environment",
    "is_strict",
    "is_tui_disabled",
    "log_format",
    "log_length",
    "log_level",
    "name",
    "processes",
    // Used only by templates, which are an error of their own.
    "vars",
    "version",
  ]),
  errors: ["env_cmds", "extends", "shell"],
};

const PROCESS_FIELDS: FieldRules = {
  quiet: new Set([
    "availability",
    "color",
    "command",
    "depends_on",
    "description",
    "disable_ansi_colors",
    "disable_stderr_color",
    "disabled",
    "env_file",
    "environment",
    "is_disabled",
    "is_dotenv_disabled",
    "is_foreground",
    "is_template_disabled",
    "namespace",
    "readiness_probe",
    "replicas",
    "success_exit_codes",
    "vars",
    "working_dir",
  ]),
  errors: [
    "entrypoint",
    "extends",
    "is_daemon",
    "is_elevated",
    "mcp",
    "schedule",
  ],
};

/** `$$`, `${NAME}`, `${NAME:-default}`, or another `${...}` form. */
const SUBSTITUTION_RE =
  /\$\$|\$\{([A-Za-z_]\w*)(?:(:?-)([^{}]*))?\}|\$\{[^}\n]*\}?/g;

/** A reference to another variable inside a dotenv value. */
const DOTENV_REFERENCE_RE = /\$\{?[A-Z_]/;

/** The names `--app` takes, which `local session restart` can find. */
const NAME_RE = /^[A-Za-z0-9_-]+$/;

/** The file that {@link writeProcessCompose} makes. */
export const NEW_FILENAME = "process-compose.yaml";

type Env = Record<string, string | undefined>;
type Fields = Record<string, unknown>;

/** The processes a file starts, and what to tell the user about it. */
export type ProcessComposeFile = {
  filename: string;
  processes: NamedCommand[];
  /** Processes the file says not to start. */
  skipped: string[];
  warnings: string[];
};

/** One file being read. */
class Reader {
  readonly filename: string;
  readonly cwd: string;
  readonly env: Env;
  readonly warnings: string[] = [];

  constructor(filename: string, cwd: string, env: Env) {
    this.filename = filename;
    this.cwd = cwd;
    this.env = env;
  }

  fail(message: string): never {
    throw new ValidationError(
      `${this.filename}: ${message}\n\nTo start your app without this file, pass its command after --, or use --app.`,
      "process-compose",
    );
  }

  warn(message: string): void {
    this.warnings.push(`${this.filename}: ${message}`);
  }

  /** Fail or warn on the fields that have no effect here. */
  checkFields(fields: Fields, { quiet, errors }: FieldRules, owner = ""): void {
    const set = Object.keys(fields).filter((name) => isSet(fields[name]));
    const blocking = set.filter((name) => errors.includes(name));
    if (blocking.length > 0) {
      this.fail(`${owner}${blocking.join(", ")} is not supported yet.`);
    }
    const ignored = set.filter(
      (name) => !(quiet.has(name) || name.startsWith("x-")),
    );
    if (ignored.length > 0) {
      this.warn(`${owner}${ignored.join(", ")} has no effect here.`);
    }
  }

  /** The variables of a dotenv file, or undefined when there is no file. */
  async dotenv(path: string): Promise<Record<string, string> | undefined> {
    if (!existsSync(path)) {
      return;
    }
    // Missing in Node.js 20.0 to 20.11, which the CLI still runs on.
    const parse = parseEnv as typeof parseEnv | undefined;
    if (!parse) {
      return this.fail(`Reading ${path} needs Node.js 20.12 or later.`);
    }
    const vars = parse(await readFile(path, "utf-8")) as Record<string, string>;
    const references = Object.keys(vars).filter((name) =>
      DOTENV_REFERENCE_RE.test(vars[name] ?? ""),
    );
    if (references.length > 0) {
      this.warn(
        `${references.join(", ")} in ${path} is passed on as written, without filling in the variables it names.`,
      );
    }
    return vars;
  }

  /** An `environment` list of `NAME=value` entries. */
  environment(value: unknown, owner = ""): Record<string, string> {
    if (!isSet(value)) {
      return {};
    }
    if (!Array.isArray(value)) {
      return this.fail(
        `${owner}environment must be a list of NAME=value entries.`,
      );
    }
    return Object.fromEntries(
      value.map((entry) => {
        const text = String(entry);
        const split = text.indexOf("=");
        return split > 0
          ? [text.slice(0, split), text.slice(split + 1)]
          : this.fail(`${owner}environment has "${text}", not NAME=value.`);
      }),
    );
  }

  /** Parse the file, after filling in its `${NAME}`s as process-compose does. */
  async project(raw: string, dotenv: Env): Promise<Fields> {
    // Loaded only for a project that has a file.
    const { parse } = await import("@std/yaml/parse");
    let otherForms: string[] = [];
    const text = raw.replace(
      SUBSTITUTION_RE,
      (match, name?: string, operator?: string, fallback = "") => {
        if (match === "$$") {
          return "$";
        }
        if (!name) {
          otherForms.push(match);
          return match;
        }
        const value = dotenv[name] ?? this.env[name];
        return operator === ":-" ? value || fallback : (value ?? fallback);
      },
    );
    let project: unknown;
    try {
      project = parse(text);
      if (isMapping(project) && project["disable_env_expansion"] === true) {
        project = parse(raw);
        otherForms = [];
      }
    } catch (error) {
      return this.fail(error instanceof Error ? error.message : String(error));
    }
    if (otherForms.length > 0) {
      this.fail(
        `${otherForms.join(", ")} is not supported, only \${NAME} and \${NAME:-default}. Write $$ for a plain $.`,
      );
    }
    return isMapping(project)
      ? project
      : this.fail("the file has no processes.");
  }

  /** One entry of `processes` that starts. */
  async process(
    name: string,
    fields: Fields,
    shared: { dotenv: Record<string, string>; env: Record<string, string> },
  ): Promise<NamedCommand> {
    const owner = `${name}: `;
    if (!NAME_RE.test(name)) {
      this.fail(`rename "${name}" to use only letters, digits, "_", and "-".`);
    }
    this.checkFields(fields, PROCESS_FIELDS, owner);
    if (Number(fields["replicas"] ?? 1) > 1) {
      this.fail(`${owner}replicas above 1 is not supported yet.`);
    }
    const { command, working_dir: workingDir, env_file: envFile } = fields;
    if (typeof command !== "string" || !command.trim()) {
      return this.fail(`${owner}it has no command.`);
    }
    const templated = [
      fields["is_template_disabled"] === true ? "" : command,
      workingDir,
      envFile,
      fields["environment"],
      JSON.stringify(fields["readiness_probe"]),
    ];
    if (templated.some((value) => String(value).includes("{{"))) {
      this.fail(`${owner}{{ }} templates are not supported yet.`);
    }
    const cwd = isSet(workingDir)
      ? resolve(this.cwd, String(workingDir))
      : this.cwd;
    const fileEnv = isSet(envFile)
      ? ((await this.dotenv(resolve(cwd, String(envFile)))) ??
        this.fail(`${owner}env_file ${String(envFile)} was not found.`))
      : {};
    // The CLI's own env wins over .env, and everything else over both.
    const dotenv = Object.entries(
      fields["is_dotenv_disabled"] === true ? {} : shared.dotenv,
    ).filter(([key]) => this.env[key] === undefined);
    const ownEnv = this.environment(fields["environment"], owner);
    return {
      name,
      command: command.trim(),
      cwd,
      env: {
        ...Object.fromEntries(dotenv),
        [PROCESS_NAME_ENV]: name,
        PC_REPLICA_NUM: "0",
        ...shared.env,
        ...fileEnv,
        ...ownEnv,
      },
      dsnFile: this.dsnFile([
        [undefined, ownEnv],
        [String(envFile), fileEnv],
        [undefined, shared.env],
        [".env", Object.fromEntries(dotenv)],
      ]),
      shell:
        this.env["COMPOSE_SHELL"] ||
        (process.platform === "win32" ? undefined : "bash"),
      endsRun: this.endsRun(fields["availability"], owner),
      dependsOn: this.dependencies(fields["depends_on"], owner),
      readinessProbe: this.probe(fields["readiness_probe"], cwd, owner),
      successExitCodes: [fields["success_exit_codes"] ?? []].flat().map(Number),
    };
  }

  /**
   * The dotenv file that sets a process's DSN, from its env sources in order of
   * precedence. None when the user's own env sets one too.
   */
  dsnFile(
    sources: [file: string | undefined, vars: Record<string, string>][],
  ): string | undefined {
    return this.env["SENTRY_DSN"] || detectFromEnv(this.env)
      ? undefined
      : sources.find(
          // Any value counts, as one that is no valid DSN is in the app's env too.
          ([, vars]) => vars["SENTRY_DSN"] || detectFromEnv(vars),
        )?.[0];
  }

  /** The entries of a `depends_on`. */
  dependencies(value: unknown, owner: string): Dependency[] {
    if (!isSet(value)) {
      return [];
    }
    if (!isMapping(value)) {
      return this.fail(`${owner}depends_on must map names to conditions.`);
    }
    return Object.entries(value).map(([name, fields]) => {
      const wanted =
        (isMapping(fields) ? fields["condition"] : undefined) ??
        "process_started";
      const condition = DEPENDENCY_CONDITIONS.find((c) => c === wanted);
      return condition
        ? { name, condition }
        : this.fail(
            `${owner}the depends_on condition ${JSON.stringify(wanted)} is not supported. Use ${DEPENDENCY_CONDITIONS.join(", ")}.`,
          );
    });
  }

  /** A `readiness_probe`, with process-compose's defaults. */
  probe(
    value: unknown,
    cwd: string,
    owner: string,
  ): ReadinessProbe | undefined {
    if (!isSet(value)) {
      return;
    }
    const where = `${owner}readiness_probe`;
    if (!isMapping(value)) {
      return this.fail(`${where} must have exec or http_get.`);
    }
    // A number below its minimum gives the default.
    const seconds = (field: string, minimum: number, fallback: number) => {
      const number = Number(value[field] ?? fallback);
      return number >= minimum ? number : fallback;
    };
    const { exec, http_get: http } = value;
    let check: ReadinessProbe["check"];
    if (isMapping(exec) && typeof exec["command"] === "string") {
      check = {
        command: exec["command"],
        cwd: resolve(
          this.cwd,
          isSet(exec["working_dir"]) ? String(exec["working_dir"]) : cwd,
        ),
      };
    } else if (isMapping(http)) {
      const text = (field: string, fallback: string) =>
        isSet(http[field]) ? String(http[field]) : fallback;
      const port = text("port", "");
      const url = `${text("scheme", "http").toLowerCase()}://${text("host", "127.0.0.1")}${port && `:${port}`}${text("path", "/")}`;
      if (!URL.canParse(url)) {
        this.fail(`${where} has no valid URL: ${url}`);
      }
      const headers = isMapping(http["headers"]) ? http["headers"] : {};
      check = {
        url,
        headers: Object.fromEntries(
          Object.entries(headers).map(([name, header]) => [
            name,
            String(header),
          ]),
        ),
        status: Number(http["status_code"] ?? 200),
      };
    } else {
      return this.fail(`${where} must have exec or http_get.`);
    }
    return {
      check,
      initialDelaySeconds: seconds("initial_delay_seconds", 0, 0),
      periodSeconds: seconds("period_seconds", 1, 10),
      timeoutSeconds: seconds("timeout_seconds", 1, 1),
      failureThreshold: seconds("failure_threshold", 1, 3),
    };
  }

  /** Check dependencies and directories, and drop dependencies not started. */
  linkDependencies(processes: NamedCommand[], skipped: string[]): void {
    const byName = new Map(processes.map((process) => [process.name, process]));
    for (const process of processes) {
      const { name, cwd = this.cwd, dependsOn = [] } = process;
      process.dependsOn = dependsOn.filter((dependency) => {
        const { name: other, condition } = dependency;
        const target = byName.get(other);
        if (target) {
          if (condition === "process_healthy" && !target.readinessProbe) {
            this.fail(
              `${name}: it waits for ${other} to be healthy, but ${other} has no readiness_probe.`,
            );
          }
          return true;
        }
        if (!skipped.includes(other)) {
          this.fail(`${name}: depends_on names ${other}, which is not there.`);
        }
        this.warn(
          `${name}: it doesn't wait for ${other}, which isn't started.`,
        );
        return false;
      });
      // One that waits can run in a directory that another process makes.
      if (
        process.dependsOn.length === 0 &&
        !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()
      ) {
        this.fail(`${name}: working_dir ${cwd} is not a directory.`);
      }
    }
    const cycle = findCycle(
      new Map(
        processes.map(({ name, dependsOn = [] }) => [
          name,
          dependsOn.map((dependency) => dependency.name),
        ]),
      ),
    );
    if (cycle) {
      this.fail(`depends_on goes in a circle: ${cycle.join(" → ")}.`);
    }
  }

  /** Which exits of a process stop the others, from its `availability`. */
  endsRun(availability: unknown, owner: string): NamedCommand["endsRun"] {
    if (!isMapping(availability)) {
      return "never";
    }
    const { restart } = availability;
    if (restart === "always" || restart === "on_failure") {
      this.warn(
        `${owner}availability.restart has no effect here, so it is not restarted when it exits.`,
      );
    }
    if (availability["exit_on_skipped"] === true) {
      this.warn(`${owner}availability.exit_on_skipped has no effect here.`);
    }
    if (availability["exit_on_end"] === true) {
      return "always";
    }
    return restart === "exit_on_failure" ? "failure" : "never";
  }
}

/** Whether a field has a value that asks for something. */
function isSet(value: unknown): boolean {
  return typeof value === "object" && value !== null
    ? Object.keys(value).length > 0
    : value !== undefined && value !== null && value !== false && value !== "";
}

/**
 * The name of the process-compose file in `cwd`, if any. None inside a
 * process that such a file started: one that runs `sentry local` would
 * otherwise start itself without end.
 */
export function findProcessCompose(
  cwd: string,
  env: Env = process.env,
): string | undefined {
  return env[PROCESS_NAME_ENV]
    ? undefined
    : FILENAMES.find((name) => existsSync(join(cwd, name)));
}

/** Whether `cwd` has a file that process-compose reads, an override included. */
export function hasProcessCompose(cwd: string): boolean {
  return [...FILENAMES, ...OVERRIDE_FILENAMES].some((name) =>
    existsSync(join(cwd, name)),
  );
}

/** The text of a process-compose file that starts these apps. */
export async function formatProcessCompose(
  apps: readonly SuggestedApp[],
): Promise<string> {
  const { stringify } = await import("@std/yaml/stringify");
  // A single `$` can start a `${NAME}` to fill in.
  const escape = (text: string) => text.replaceAll("$", "$$$$");
  return stringify({
    processes: Object.fromEntries(
      apps.map(({ name, command, directory }) => [
        name,
        { command: escape(command), working_dir: escape(directory) },
      ]),
    ),
  });
}

/** Write a new process-compose file in `cwd`. Fails when it exists. */
export async function writeProcessCompose(
  cwd: string,
  text: string,
): Promise<void> {
  await writeFile(join(cwd, NEW_FILENAME), text, { flag: "wx" });
}

/** Read the process-compose file in `cwd`, if there is one. */
export async function readProcessCompose(
  cwd: string,
  env: Env = process.env,
): Promise<ProcessComposeFile | undefined> {
  const filename = findProcessCompose(cwd, env);
  if (!filename) {
    return;
  }
  const reader = new Reader(filename, cwd, env);
  const override = OVERRIDE_FILENAMES.find((name) =>
    existsSync(join(cwd, name)),
  );
  if (override) {
    reader.fail(`${override} is not supported yet.`);
  }
  const dotenv = (await reader.dotenv(join(cwd, ".env"))) ?? {};
  const project = await reader.project(
    await readFile(join(cwd, filename), "utf-8"),
    dotenv,
  );
  reader.checkFields(project, PROJECT_FIELDS);
  const shared = { dotenv, env: reader.environment(project["environment"]) };
  const entries = isMapping(project["processes"])
    ? Object.entries(project["processes"])
    : [];
  const skipped: string[] = [];
  const processes = await Promise.all(
    entries.flatMap(([name, fields]) => {
      if (!isMapping(fields)) {
        return reader.fail(`${name}: it has no command.`);
      }
      // is_disabled, a string, wins over disabled. A foreground process starts
      // only when someone asks process-compose for it.
      const disabled = fields["is_disabled"] ?? fields["disabled"];
      if (
        disabled === true ||
        disabled === "true" ||
        fields["is_foreground"] === true
      ) {
        skipped.push(name);
        return [];
      }
      return [reader.process(name, fields, shared)];
    }),
  );
  if (processes.length === 0) {
    reader.fail("it has no process to start.");
  }
  reader.linkDependencies(processes, skipped);
  return { filename, processes, skipped, warnings: reader.warnings };
}
