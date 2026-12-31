/**
 * Docker Compose for `sentry local run`: gives each service the variables that
 * send its events to the run, in a Compose file added after the user's own.
 *
 * A container can't use the loopback address that other apps get. Docker
 * Desktop and its macOS and Windows alternatives name the host
 * `host.docker.internal` and pass it on to loopback. Docker Engine on Linux
 * doesn't, so there the run listens on the address of Docker's own bridge.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  join,
  relative,
  resolve,
} from "node:path";
import { promisify } from "node:util";
import { sentry } from "../../lib/app-identity.js";
import { composeSources } from "../../lib/compose-service.js";
import {
  COMPOSE_FILENAMES,
  COMPOSE_OVERRIDE_FILENAMES,
} from "../../lib/dev-script.js";
import { detectFromEnv, SENTRY_DSN_ENV } from "../../lib/dsn/env.js";
import { stringifyUnknown } from "../../lib/errors.js";
import { sanitize } from "../../lib/formatters/local.js";
import { logger } from "../../lib/logger.js";
import { findPage } from "./page-visit.js";
import { whichSync } from "../../lib/which.js";
import type { AppPortForContainer } from "./app-port.js";

const execFileAsync = promisify(execFile);

/** Compose's options before the subcommand that take a value. */
const VALUE_OPTIONS = new Set([
  "-f",
  "--file",
  "-p",
  "--project-name",
  "--project-directory",
  "--env-file",
  "--profile",
  "--parallel",
  "--ansi",
  "--progress",
]);

/** The subcommands that start new containers. Others use those that exist. */
const STARTING_SUBCOMMANDS = new Set(["up", "run", "watch"]);

/** The options that make `up` or `run` return while its containers go on. */
const BACKGROUND_OPTIONS = ["-d", "--detach", "--wait"];

/** A service, with what its environment has before the run adds to it. */
export type ComposeService = {
  name: string;
  env: Record<string, string>;
  /** Where its code is, when the project builds it. */
  cwd?: string;
  /** The dotenv file its DSN comes from, which the run's DSN beats. */
  dsnFile?: string | undefined;
  /** Where the project's code in it is. None for a ready-made image. */
  sources: string[];
  /** Whether the project sets a Sentry or OpenTelemetry variable for it. */
  namesSentry: boolean;
  /** Where this machine reaches the first port that it publishes. */
  page?: URL | undefined;
};

export type ComposeProject = {
  services: ComposeService[];
  /** The services that the command starts and that go on running. */
  startedServices: () => Promise<Set<string>>;
  /** The bridge address its containers send to, unless they reach loopback. */
  bridgeAddress: string | undefined;
  /** How a service's port is reached. */
  portFor: (service: string) => AppPortForContainer;
  /** The command and variables that add a Compose file to the user's. */
  withFile: (file: string) => {
    args: string[];
    env: Record<string, string>;
  };
};

/** The command and variables to run a project with, and its cleanup. */
export type InjectedCompose = ReturnType<ComposeProject["withFile"]> & {
  cleanup: () => Promise<void>;
};

type ComposeCommand = {
  /** `docker compose` or `docker-compose`, with the options before `rest`. */
  prefix: string[];
  /** The subcommand and its arguments. */
  rest: string[];
  /** Whether the user names the files, with `-f`. */
  namesFiles: boolean;
  projectDirectory?: string | undefined;
};

/** Read a command that runs Docker Compose, or undefined for any other. */
export function parseComposeCommand(
  args: readonly string[],
): ComposeCommand | undefined {
  const [program = "", next] = args;
  const name = basename(program).replace(/\.exe$/i, "");
  let index: number;
  if (name === "docker-compose") index = 1;
  else if (name === "docker" && next === "compose") index = 2;
  else return undefined;

  let namesFiles = false;
  let projectDirectory: string | undefined;
  for (; args[index]?.startsWith("-"); index += 1) {
    const [option = "", inline] = (args[index] ?? "").split(/=(.*)/s);
    const value = inline ?? args[index + 1];
    if (option === "-f" || option === "--file") namesFiles = true;
    if (option === "--project-directory") projectDirectory = value;
    if (inline === undefined && VALUE_OPTIONS.has(option)) index += 1;
  }
  return {
    prefix: args.slice(0, index),
    rest: args.slice(index),
    namesFiles,
    projectDirectory,
  };
}

/** What every shell passes on as it is. */
const PLAIN_COMMAND_RE = /^[\w\s./:=@,+-]+$/;

/**
 * The words of a shell command that only runs Docker Compose, or undefined for
 * any other, and for one that needs its shell.
 */
export function composeWords(command: string): string[] | undefined {
  const words = command.trim().split(/\s+/);
  return PLAIN_COMMAND_RE.test(command) && parseComposeCommand(words)
    ? words
    : undefined;
}

/** The files Compose reads without `-f`, in `directory` or the nearest parent. */
export function defaultComposeFiles(directory: string): string[] {
  const inDirectory = (names: readonly string[]) =>
    names.map((name) => join(directory, name)).find((path) => existsSync(path));
  const file = inDirectory(COMPOSE_FILENAMES);
  if (file) {
    const override = inDirectory(COMPOSE_OVERRIDE_FILENAMES);
    return override ? [file, override] : [file];
  }
  const parent = dirname(directory);
  return parent === directory ? [] : defaultComposeFiles(parent);
}

/** Where containers reach a port of this machine. */
async function containerRoute(
  cwd: string,
): Promise<Pick<AppPortForContainer, "address" | "host">> {
  const desktop = { address: "127.0.0.1", host: "host.docker.internal" };
  if (process.platform !== "linux") return desktop;
  const docker = async (...args: string[]): Promise<string> =>
    (await execFileAsync("docker", args, { cwd, timeout: 10_000 })).stdout;
  const info = await docker(
    "info",
    "--format",
    "{{.OperatingSystem}} {{.SecurityOptions}}",
  );
  if (info.startsWith("Docker Desktop")) return desktop;
  if (info.includes("name=rootless")) {
    throw new Error("rootless Docker can't reach this machine");
  }
  // Any other name is a bridge of the user's own, which may be on the LAN.
  const address = await docker(
    "network",
    "inspect",
    "bridge",
    "--format",
    '{{if eq (index .Options "com.docker.network.bridge.name") "docker0"}}{{(index .IPAM.Config 0).Gateway}}{{end}}',
  ).catch((error: unknown) => {
    logger.debug("Could not read Docker's bridge network", error);
    return "";
  });
  if (!address.trim()) {
    throw new Error("Docker has no default bridge network");
  }
  return { address: address.trim(), host: address.trim() };
}

/**
 * A port that stays the same across runs: Compose recreates a container when
 * its environment changes, and drops the files it wrote.
 */
function usualPort(cwd: string, service: string): number {
  const hash = createHash("sha256").update(`${cwd}\0${service}`).digest();
  // Below the ports that systems hand out on their own.
  return 20_000 + (hash.readUInt32BE(0) % 12_000);
}

/** One service in `docker compose config --format json`. */
type ServiceConfig = {
  environment?: Record<string, string | null> | string[] | null;
  env_file?: { path?: string }[] | null;
  build?: { context?: string } | null;
  depends_on?: Record<string, { condition?: string }> | null;
  scale?: number;
  deploy?: { replicas?: number } | null;
  ports?: { published?: string; host_ip?: string; protocol?: string }[] | null;
};
type ProjectConfig = { services?: Record<string, ServiceConfig> };

/** Where this machine reaches the first port that a service publishes. */
function pageOf({ ports }: ServiceConfig): URL | undefined {
  const port = ports?.find(
    ({ published, protocol = "tcp" }) => published && protocol === "tcp",
  );
  return (
    port && findPage(`http://${port.host_ip ?? "0.0.0.0"}:${port.published}`)
  );
}

/** The options of `up` whose value is a service that they don't start. */
const SERVICE_OPTIONS = new Set([
  "--attach",
  "--exit-code-from",
  "--no-attach",
]);

/** The services that a command names, of all that the project has. */
function namedServices(
  [subcommand, ...args]: readonly string[],
  all: ReadonlySet<string>,
): string[] {
  const names = args.filter(
    (arg, index) => all.has(arg) && !SERVICE_OPTIONS.has(args[index - 1] ?? ""),
  );
  // After its service, `run` has the container's own command.
  return subcommand === "run" ? names.slice(0, 1) : names;
}

/**
 * Of the services in a started project, those that go on running: not those
 * with no container, and not those that others wait for to finish.
 */
function longRunning(
  services: Record<string, ServiceConfig>,
  args: readonly string[],
): Set<string> {
  const scaled = new Map(
    args.flatMap((arg) => {
      const [, name = "", count] =
        /^(?:--scale=)?([\w.-]+)=(\d+)$/.exec(arg) ?? [];
      return count === undefined ? [] : [[name, Number(count)] as const];
    }),
  );
  const jobs = new Set(
    Object.values(services).flatMap(({ depends_on }) =>
      Object.entries(depends_on ?? {}).flatMap(([name, { condition }]) =>
        condition === "service_completed_successfully" ? [name] : [],
      ),
    ),
  );
  return new Set(
    Object.entries(services).flatMap(([name, { scale, deploy }]) =>
      jobs.has(name) ||
      (scaled.get(name) ?? scale ?? deploy?.replicas ?? 1) === 0
        ? []
        : [name],
    ),
  );
}

/**
 * The dotenv file that a service's DSN comes from: one in its `env_file`, or
 * the one Compose fills in `${SENTRY_DSN}` from. None when the Compose file or
 * the shell sets it.
 */
function dsnFileOf(
  env: Record<string, string>,
  written: ServiceConfig | undefined,
  interpolation: Record<string, string>,
  shellEnv: Record<string, string | undefined>,
  cwd: string,
): string | undefined {
  const variable = env[SENTRY_DSN_ENV]
    ? SENTRY_DSN_ENV
    : detectFromEnv(env)?.sourcePath;
  if (!variable) return undefined;
  const names = [written?.environment ?? []]
    .flat()
    .flatMap((entry) =>
      typeof entry === "string" ? [entry.split("=", 1)[0]] : Object.keys(entry),
    );
  if (!names.includes(variable)) {
    const path = written?.env_file?.at(-1)?.path;
    return path ? relative(cwd, path) : "an env_file";
  }
  const value = env[variable];
  const isIn = (vars: Record<string, string | undefined>) =>
    Object.values(vars).includes(value);
  return isIn(interpolation) && !isIn(shellEnv) ? ".env" : undefined;
}

/** Read the project of a Compose command, as Compose itself resolves it. */
async function readProject(
  { prefix, rest, namesFiles, projectDirectory }: ComposeCommand,
  cwd: string,
  ownEnv: Record<string, string>,
): Promise<ComposeProject> {
  const [program = "", ...options] = prefix;
  const executable = whichSync(program) ?? program;
  const compose = async (
    args: string[],
    env: Record<string, string> = {},
  ): Promise<string> => {
    const reading = execFileAsync(executable, [...options, ...args], {
      cwd,
      env: { ...process.env, ...ownEnv, ...env },
      timeout: 30_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    // A file given as `-f -` is for the command itself, so don't wait for it.
    reading.child.stdin?.end();
    return (await reading).stdout;
  };
  const [route, environment] = await Promise.all([
    containerRoute(cwd),
    compose(["config", "--environment"]),
  ]);
  const interpolation = Object.fromEntries(
    environment.split("\n").map((line) => {
      const [name = "", value = ""] = line.split(/=(.*)/s);
      return [name, value];
    }),
  );
  const separator = interpolation["COMPOSE_PATH_SEPARATOR"] || delimiter;
  const files =
    interpolation["COMPOSE_FILE"] ||
    defaultComposeFiles(resolve(cwd, projectDirectory ?? "")).join(separator);
  const filesEnv = (list: string): Record<string, string> =>
    namesFiles ? {} : { COMPOSE_FILE: list };

  // Services of every profile, as `up <service>` starts one without its profile.
  const everyProfile = ["--profile", "*"];
  const config = ["config", "--format", "json"];
  const readServices = async (...args: string[]) =>
    (JSON.parse(await compose(args, filesEnv(files))) as ProjectConfig)
      .services ?? {};
  const [resolved, written] = await Promise.all([
    readServices(...everyProfile, ...config),
    readServices(
      ...everyProfile,
      ...config,
      "--no-interpolate",
      "--no-env-resolution",
    ),
  ]);

  return {
    startedServices: async () => {
      const names = namedServices(rest, new Set(Object.keys(resolved)));
      if (rest.includes("--no-deps") && names.length > 0) return new Set(names);
      // With names, Compose gives those and what they depend on.
      const started = await readServices(...config, ...names).catch((error) => {
        logger.debug("Could not read which services the command starts", error);
        return resolved;
      });
      return longRunning(started, rest);
    },
    services: Object.entries(resolved).map(([name, service]) => {
      const env = Object.fromEntries(
        Object.entries(service.environment ?? {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
      return {
        name,
        env,
        ...(service.build?.context && { cwd: service.build.context }),
        dsnFile: dsnFileOf(
          env,
          written[name],
          interpolation,
          { ...process.env, ...ownEnv },
          cwd,
        ),
        sources: composeSources(cwd, service),
        page: pageOf(service),
        namesSentry: Object.keys(service.environment ?? {}).some((variable) =>
          /sentry|^otel_/i.test(variable),
        ),
      };
    }),
    bridgeAddress: route.address === route.host ? route.address : undefined,
    portFor: (service) => ({ ...route, port: usualPort(cwd, service) }),
    withFile: (file) => ({
      args: [...prefix, ...(namesFiles ? ["-f", file] : []), ...rest],
      env: filesEnv([files, file].join(separator)),
    }),
  };
}

/** The last line of what a failed Docker command said, or the error itself. */
function failureReason(error: unknown): string {
  const stderr =
    error instanceof Error && "stderr" in error ? String(error.stderr) : "";
  if (stderr.includes("unknown flag: --")) {
    return "this needs Docker Compose 2.35 or later";
  }
  return sanitize(
    stderr.trim().split("\n").at(-1) || stringifyUnknown(error),
  ).trim();
}

const NOT_REACHED = "Events from the containers won't reach Sentry Local";

/**
 * The project that a command starts with Docker Compose, or undefined when it
 * starts none or its containers can't reach the run. The command then runs as
 * it is, and a warning says why.
 *
 * @param env - The command's own variables, over the ones the CLI has
 */
export async function readComposeProject(
  args: readonly string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<ComposeProject | undefined> {
  const command = parseComposeCommand(args);
  const [subcommand = "", ...rest] = command?.rest ?? [];
  if (!(command && STARTING_SUBCOMMANDS.has(subcommand))) return undefined;
  // After its service, `run` has the container's own command.
  const service = rest.findIndex((arg) => !arg.startsWith("-"));
  const ownOptions =
    subcommand === "run" && service !== -1 ? rest.slice(0, service) : rest;
  const inBackground =
    subcommand !== "watch" &&
    BACKGROUND_OPTIONS.find((option) => ownOptions.includes(option));
  if (inBackground) {
    logger.warn(
      `${NOT_REACHED}: with ${inBackground}, Docker Compose returns while they run, and this run ends. Pass --detach to ${sentry`local run`} instead.`,
    );
    return undefined;
  }
  try {
    return await readProject(command, cwd, env);
  } catch (error) {
    logger.debug("Could not read the Docker Compose project", error);
    logger.warn(`${NOT_REACHED}: ${failureReason(error)}`);
    return undefined;
  }
}

/**
 * Whether a Compose command passes a signal that only it gets on to Compose.
 * `docker` does since version 25; `docker-compose` is Compose itself.
 */
export async function dockerPassesSignalsOn(
  args: readonly string[],
): Promise<boolean> {
  if (args[1] !== "compose") return true;
  try {
    const { stdout } = await execFileAsync(
      whichSync(args[0] ?? "") ?? "docker",
      ["version", "--format", "{{.Client.Version}}"],
      { timeout: 10_000 },
    );
    return Number.parseInt(stdout, 10) >= 25;
  } catch (error) {
    logger.debug("Could not read Docker's version", error);
    return false;
  }
}

/**
 * Add a Compose file that gives each service what `envFor` returns. Returns
 * the command and variables to run with, and removes the file with `cleanup`.
 * Undefined, with a warning, when the containers can't get a port.
 */
export async function injectComposeEnv(
  project: ComposeProject,
  envFor: (
    service: ComposeService,
  ) => Promise<Record<string, string | undefined>>,
): Promise<InjectedCompose | undefined> {
  let services: Record<string, unknown>;
  try {
    services = Object.fromEntries(
      await Promise.all(
        project.services.map(async (service) => {
          const added = Object.entries(await envFor(service)).flatMap(
            ([name, value]) =>
              value === undefined || value === service.env[name]
                ? []
                : // Compose fills in a single `$`.
                  [[name, value.replaceAll("$", "$$$$")]],
          );
          return [service.name, { environment: Object.fromEntries(added) }];
        }),
      ),
    );
  } catch (error) {
    logger.warn(`${NOT_REACHED}: ${failureReason(error)}`);
    return undefined;
  }
  const directory = await mkdtemp(join(tmpdir(), "sentry-local-compose-"));
  const file = join(directory, "sentry-local.json");
  await writeFile(file, JSON.stringify({ services }));
  return {
    ...project.withFile(file),
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}
