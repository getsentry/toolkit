/**
 * The services of a Compose file with no app in it, such as a database, for a
 * `sentry local run` that starts the apps next to it.
 */

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { readComposeWithoutApp } from "../../lib/dev-script.js";
import {
  CliError,
  signalExitCode,
  stringifyUnknown,
} from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import {
  type ComposeProject,
  failureReason,
  type InjectedCompose,
  readComposeProject,
} from "./docker-compose.js";

const execFileAsync = promisify(execFile);

const COMPOSE = ["docker", "compose"];

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** A command that starts Compose itself, so the run doesn't. */
const COMPOSE_RE = /\bdocker[- ]compose\b/;

export type BackingServices = {
  /** Stop the services that this run started. Later calls do nothing. */
  stop: () => Promise<void>;
};

/** Whether one of the commands, or what they run, starts Compose. */
export const startsCompose = (commands: readonly string[]): boolean =>
  commands.some((command) => COMPOSE_RE.test(command));

/**
 * Start the services that don't run yet, and wait until they are up. Those
 * that run stay as they are, also after the run. Without Docker the apps
 * start anyway, as their database may be elsewhere.
 *
 * @param inject - Gives the services what sends their events to this run.
 *   Without it, containers that exist are never replaced.
 */
export async function startBackingServices(
  cwd: string,
  inject?: (project: ComposeProject) => Promise<InjectedCompose | undefined>,
): Promise<BackingServices | undefined> {
  const file = await readComposeWithoutApp(cwd, process.env);
  if (!file) return undefined;

  let command = COMPOSE;
  let env = process.env;
  const compose = async (...args: string[]): Promise<string[]> => {
    const [program = "", ...options] = command;
    const { stdout } = await execFileAsync(program, [...options, ...args], {
      cwd,
      env,
    });
    return stdout.split("\n").filter(Boolean);
  };

  let names: string[];
  try {
    const [all, running] = await Promise.all([
      compose("config", "--services"),
      compose("ps", "--services", "--status", "running"),
    ]);
    names = all.filter((name) => !running.includes(name));
  } catch (error) {
    logger.warn(
      `Could not start the services in ${file.filename}: ${failureReason(error)}`,
    );
    return undefined;
  }
  if (names.length === 0) return undefined;

  const project = inject && (await readComposeProject([...COMPOSE, "up"], cwd));
  const injected = project && (await inject(project));
  if (injected) {
    command = injected.args.slice(0, -1);
    env = { ...process.env, ...injected.env };
  }
  let stopped: Promise<void> | undefined;
  const stop = () =>
    (stopped ??= (async () => {
      logger.info(`Stopping ${names.join(", ")}`);
      const [program = "", ...options] = command;
      // Out of reach of a second Ctrl-C, which would leave containers running.
      const child = spawn(program, [...options, "stop", ...names], {
        cwd,
        env,
        stdio: ["ignore", 2, 2],
        detached: process.platform !== "win32",
      });
      const isStopped = await new Promise<boolean>((done) => {
        child.once("error", () => done(false));
        child.once("close", (code) => done(code === 0));
      });
      if (!isStopped) {
        logger.warn(
          `Could not stop ${names.join(", ")}. Stop them with: docker compose stop ${names.join(" ")}`,
        );
      }
      await injected?.cleanup();
    })());

  logger.info(`Starting ${names.join(", ")} from ${file.filename}`);
  const [program = "", ...options] = command;
  const child = spawn(
    program,
    [
      ...options,
      "up",
      "--detach",
      "--wait",
      "--no-deps",
      ...(injected ? [] : ["--no-recreate"]),
      ...names,
    ],
    { cwd, env, stdio: ["ignore", 2, 2] },
  );
  let interrupted: NodeJS.Signals | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    interrupted = signal;
    child.kill(signal);
  };
  for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
  try {
    const failed = await new Promise<boolean>((done, fail) => {
      child.once("error", fail);
      child.once("close", (code) => done(code !== 0));
    });
    if (interrupted) {
      await stop();
      throw new CliError(
        `Stopped while ${names.join(", ")} started.`,
        signalExitCode(interrupted),
      );
    }
    // It also fails for a job that is done, so ask the containers themselves.
    const up = failed
      ? await compose(
          "ps",
          "--all",
          "--format",
          "{{.Service}} {{.State}} {{.ExitCode}} {{.Health}}",
        )
      : undefined;
    const down = names.filter(
      (name) =>
        up &&
        !up.some((line) =>
          [
            `${name} running 0 `,
            `${name} running 0 healthy`,
            `${name} exited 0 `,
          ].includes(line),
        ),
    );
    if (down.length > 0) {
      logger.warn(
        `Not up: ${down.join(", ")}. See why with: docker compose logs ${down.join(" ")}`,
      );
    }
  } catch (error) {
    if (!interrupted) {
      await stop();
      logger.warn(
        `Could not start the services in ${file.filename}: ${stringifyUnknown(error)}`,
      );
      return undefined;
    }
    throw error;
  } finally {
    for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
  }
  return { stop };
}
