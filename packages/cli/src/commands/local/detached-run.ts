/**
 * `sentry local run --detach` and `--wait`: start the run again in a
 * background process, and return once the processes it reports to the Local
 * daemon have started or are ready.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { InferOutput } from "valibot";
import { sentry } from "../../lib/app-identity.js";
import {
  CliError,
  EXIT,
  signalExitCode,
  ValidationError,
} from "../../lib/errors.js";
import { bold } from "../../lib/formatters/colors.js";
import {
  commandArg,
  LOCAL_EVENT_SCHEMA_VERSION,
  printLocalViewerHint,
} from "../../lib/formatters/local.js";
import { formatLocalProcessList } from "../../lib/formatters/local-lists.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { LOCAL_ORG } from "../../lib/local-server.js";
import { logger } from "../../lib/logger.js";
import type {
  LocalObservation,
  LocalProcess,
  LocalSessionViewSchema,
} from "../../output-schemas/local.js";
import { ensureLocalDaemon, requestLocalDaemon, selfArgs } from "./daemon.js";
import { describeLeftovers, leftoversOf, lostItsRun } from "./leftover-apps.js";
import type { NamedCommand } from "./process-names.js";
import { isLoopbackHost } from "./server.js";
import { openLocalUiIfRequested } from "./ui.js";

/** `type` of the one record `--detach --json` writes. */
const DETACHED_RUN_TYPE = "detached_run";

/** Marks the background process that `--detach` starts. */
const DETACHED_ENV = "SENTRY_LOCAL_DETACHED";

const POLL_MS = 200;

type SessionView = InferOutput<typeof LocalSessionViewSchema>;

/**
 * Whether this process is the background one. Clears the mark, so the apps
 * it starts don't inherit it.
 */
export function takeDetachedMarker(): boolean {
  const marked = process.env[DETACHED_ENV] === "1";
  delete process.env[DETACHED_ENV];
  return marked;
}

/** Refuse the flags that need the run in this terminal. */
export function validateDetach(flags: {
  readonly host: string;
  readonly verify: boolean;
  readonly "capture-output": boolean;
}): void {
  if (flags.verify) {
    throw new ValidationError(
      "--verify stops the run once it has its answer, so it can't be used with --detach or --wait.",
      "detach",
    );
  }
  if (!flags["capture-output"]) {
    throw new ValidationError(
      "--no-capture-output can't be used with --detach or --wait: without a terminal, the app's output would be lost.",
      "detach",
    );
  }
  if (!isLoopbackHost(flags.host)) {
    throw new ValidationError(
      "--detach and --wait need a loopback --host (localhost, 127.0.0.1, or ::1), because the run uses a session of the Local daemon.",
      "host",
    );
  }
}

type DetachedRunOptions = {
  readonly apps: readonly NamedCommand[];
  /** The command after `--`; with no apps either, the run detects it. */
  readonly command: readonly string[];
  /** The processes the run will start. */
  readonly expected: readonly Pick<
    NamedCommand,
    "name" | "endsRun" | "readinessProbe"
  >[];
  /** Label of the session it runs in. */
  readonly label: string;
  readonly cwd: string;
  readonly host: string;
  readonly port: number | undefined;
  readonly maxEnvelopes: number | undefined;
  /** Wait until every process is ready, not only started. */
  readonly wait: boolean;
  /** Seconds to wait; 0 waits as long as it takes. */
  readonly timeoutS: number;
  readonly json: boolean;
  readonly open: boolean;
};

type DetachedRunResult =
  | { interrupted: NodeJS.Signals; session?: never; processes?: never }
  | {
      interrupted?: never;
      session: SessionView;
      processes: LocalProcess[];
    };

/** The arguments of the background `sentry local run`. */
function runArgs(options: DetachedRunOptions): string[] {
  const { apps, command, host, label, maxEnvelopes, port } = options;
  return [
    "local",
    "run",
    "--session",
    label,
    "--host",
    host,
    ...(port === undefined ? [] : ["--port", String(port)]),
    ...(maxEnvelopes === undefined
      ? []
      : ["--max-envelopes", String(maxEnvelopes)]),
    ...apps.flatMap((app) => ["--app", `${app.name}=${app.command}`]),
    ...(command.length > 0 ? ["--", ...command] : []),
  ];
}

/** Read the session `label`, or `undefined` while there is none. */
async function viewSession(
  daemon: Awaited<ReturnType<typeof ensureLocalDaemon>>,
  label: string,
): Promise<SessionView | undefined> {
  const response = await requestLocalDaemon(
    daemon,
    `/sessions/${encodeURIComponent(label)}`,
  );
  if (!response.ok) {
    await response.body?.cancel();
    return undefined;
  }
  return (await response.json()) as SessionView;
}

/**
 * A second run of the same processes would fight the first one for its ports,
 * and `local session restart` could not tell the two apart.
 */
function refuseSecondRun(
  session: SessionView | undefined,
  names: readonly string[],
): void {
  if (session?.state !== "open") return;
  const { processes = [] } = session;
  // One of these could hold a port, and answer in place of the new app.
  const leftovers = leftoversOf(processes);
  if (leftovers.length > 0) throw new CliError(describeLeftovers(leftovers));
  const running = processes
    .filter((process) => !lostItsRun(process))
    .map(({ name }) => name)
    .filter((name) => names.includes(name));
  if (running.length === 0) return;
  const reference = commandArg(session.label);
  throw new CliError(
    `Session ${session.label} already runs ${running.join(", ")}. Restart with ${sentry`local session restart ${reference}`}, or stop it with ${sentry`local session close ${reference}`}.`,
  );
}

/** The error for a process that failed while its run goes on. */
function failedProcessError(label: string, process: LocalProcess): CliError {
  const reference = commandArg(label);
  const name = commandArg(process.name);
  let how = "did not start";
  if (process.signal !== undefined) how = `was killed by ${process.signal}`;
  else if (process.exitCode !== undefined)
    how = `exited with code ${process.exitCode}${process.exitCode === 0 ? " before it was ready" : ""}`;
  return new CliError(
    `${process.name} ${how}. See its output with ${sentry`log list ${LOCAL_ORG}/${reference} -q process:${name}`}. The rest of the run goes on: restart it with ${sentry`local session restart ${reference} ${name}`}, or stop the run with ${sentry`local session close ${reference}`}.`,
  );
}

/** How the background process ended, once it has. */
type Ended = { exit?: { code: number; error?: Error } };

/**
 * Poll the session until the run `child` has started its processes, and with
 * `wait` until they are ready.
 */
async function waitForRun(
  child: ChildProcess,
  ended: Ended,
  read: () => Promise<SessionView | undefined>,
  { expected, label, timeoutS, wait }: DetachedRunOptions,
): Promise<{ session: SessionView; processes: LocalProcess[] }> {
  const deadline = timeoutS > 0 ? Date.now() + timeoutS * 1000 : Infinity;
  const reference = commandArg(label);
  // Only a process-compose file keeps a run going after a failure.
  const outlived = new Set(
    expected
      .filter(({ endsRun }) => endsRun === "never")
      .map(({ name }) => name),
  );
  // Any other exit of one of these ends the run, also a successful one.
  const ending = new Set(
    expected
      .filter(({ endsRun = "always" }) => endsRun === "always")
      .map(({ name }) => name),
  );
  const ready = new Set<string>();
  for (;;) {
    // Before the read, so that a run that is over was read once more.
    const { exit } = ended;
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    const session = await read().catch((error: unknown) => {
      logger.debug("Could not read the Local session", error);
      return undefined;
    });
    if (exit) {
      if (exit.error) throw exit.error;
      if (exit.code !== 0 || !session) {
        throw new CliError(
          `The run ended with code ${exit.code}. See its output with ${sentry`log list ${LOCAL_ORG}/${reference}`}.`,
          exit.code || EXIT.GENERAL,
        );
      }
      if (wait) {
        const missed = expected.filter(
          ({ name, readinessProbe }) => readinessProbe && !ready.has(name),
        );
        if (missed.length > 0 || (expected.length > 1 && ending.size > 0)) {
          throw new CliError(
            `The run ended before ${missed.length > 0 ? `${missed.map(({ name }) => name).join(", ")} was` : "its processes were"} ready, because a process exited. See its output with ${sentry`log list ${LOCAL_ORG}/${reference}`}.`,
          );
        }
      }
      logger.warn("The run is already over: its processes have exited.");
      return { session, processes: [] };
    }
    const processes = (session?.processes ?? []).filter(
      ({ runPid }) => runPid === child.pid,
    );
    for (const process of processes) if (process.ready) ready.add(process.name);
    const failed = processes.find(
      ({ state, ready }) => state === "exited" && !ready,
    );
    if (failed && outlived.has(failed.name))
      throw failedProcessError(label, failed);
    if (
      session &&
      !failed &&
      !processes.some(
        ({ name, state }) => state === "exited" && ending.has(name),
      ) &&
      processes.length > 0 &&
      processes.every(({ state, ready }) =>
        wait ? ready : state !== "starting",
      )
    ) {
      return { session, processes };
    }
    // Until the run has reported its processes, closing the session would not
    // stop it, so don't give up on it yet.
    if (processes.length > 0 && Date.now() >= deadline) {
      const pending = processes
        .filter(({ state, ready }) => (wait ? !ready : state === "starting"))
        .map(({ name }) => name);
      throw new CliError(
        `Timed out after ${timeoutS}s waiting for ${pending.join(", ")} to ${wait ? "be ready" : "start"}. The run goes on: check it with ${sentry`local session view ${reference}`}, or stop it with ${sentry`local session close ${reference}`}.`,
        EXIT.RUN_TIMEOUT,
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await sleep(POLL_MS);
  }
}

/**
 * Start the run in the background and wait for its processes. Ctrl-C while
 * waiting stops the run. What the run says goes to a temporary file, which is
 * shown only when it fails.
 */
async function startDetachedRun(
  options: DetachedRunOptions,
): Promise<DetachedRunResult> {
  const { cwd, expected, host, label, port } = options;
  const daemon = await ensureLocalDaemon({ host, port });
  const read = () => viewSession(daemon, label);
  refuseSecondRun(
    await read(),
    expected.map(({ name }) => name),
  );

  const directory = await mkdtemp(join(tmpdir(), "sentry-local-run-"));
  const messages = join(directory, "messages");
  const file = openSync(messages, "a", 0o600);
  const ended: Ended = {};
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, selfArgs(runArgs(options)), {
      cwd,
      detached: true,
      env: { ...process.env, [DETACHED_ENV]: "1" },
      stdio: ["ignore", "ignore", file],
      windowsHide: true,
    });
  } finally {
    closeSync(file);
  }
  child.once("error", (error) => {
    ended.exit = { code: EXIT.GENERAL, error };
  });
  child.once("exit", (code, signal) => {
    ended.exit = {
      code: signal ? signalExitCode(signal) : (code ?? EXIT.GENERAL),
    };
  });

  let interrupted: NodeJS.Signals | undefined;
  const interrupt = (signal: NodeJS.Signals) => {
    interrupted = signal;
    child.kill("SIGTERM");
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const started = await waitForRun(child, ended, read, options);
    return interrupted ? { interrupted } : started;
  } catch (error) {
    if (interrupted) return { interrupted };
    process.stderr.write(await readFile(messages, "utf8"));
    throw error;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
    child.unref();
    await rm(directory, { recursive: true, force: true }).catch(
      (error: unknown) =>
        logger.debug("Could not remove the run's messages", error),
    );
  }
}

/** Start the run in the background, and report it. Returns the exit code, if not 0. */
export async function* runDetached(
  options: DetachedRunOptions,
): AsyncGenerator<CommandOutput<LocalObservation>, number | undefined> {
  const { interrupted, session, processes } = await startDetachedRun(options);
  if (interrupted) {
    return signalExitCode(interrupted);
  }
  yield new CommandOutput<LocalObservation>({
    schema_version: LOCAL_EVENT_SCHEMA_VERSION,
    type: DETACHED_RUN_TYPE,
    session: { id: session.id, label: session.label },
    processes,
  });
  const reference = commandArg(session.label);
  logger.info(
    `Running in the background in session ${bold(session.label)}. Read its logs with ${sentry`log list ${LOCAL_ORG}/${reference}`} and stop it with ${sentry`local session close ${reference}`}.`,
  );
  printLocalViewerHint(session.streamUrl, options.json);
  await openLocalUiIfRequested(options.open, session.streamUrl);
  return undefined;
}

/** The processes of a `--detach` record; other records of a run print nothing. */
export function formatDetachedRun(record: LocalObservation): string {
  return record.type === DETACHED_RUN_TYPE
    ? formatLocalProcessList(record)
    : "";
}
