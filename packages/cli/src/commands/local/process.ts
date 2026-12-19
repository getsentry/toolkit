/**
 * sentry local process restart
 *
 * Restart one process of a `sentry local run --session` without ending the
 * run, as `overmind restart <name>` does. The command reaches the run
 * through the Local daemon, which passes the restart on over the run's
 * session stream.
 */

import { LocalProcessSchema } from "../../generated/output-schemas/local.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { parseLocalSession, textParser } from "../../lib/completion-target.js";
import {
  CliError,
  EXIT,
  ResolutionError,
  ValidationError,
} from "../../lib/errors.js";
import { formatLocalControlResult } from "../../lib/formatters/local.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { buildRouteMap } from "../../lib/route-map.js";
import type { LocalProcess } from "../../output-schemas/local.js";
import {
  CONTROL_COMMAND_DEFAULTS,
  controlJson,
  sessionNotFoundError,
} from "./management.js";
import { parseTimeout } from "./run.js";

type ProcessList = { processes: LocalProcess[] };

/** How often `restart` reads the process state. */
const POLL_MS = 200;

/** How long `restart` waits when --timeout is not set, in seconds. */
const DEFAULT_WAIT_TIMEOUT_S = 30;

const PROCESS_POSITIONAL = {
  kind: "array",
  parameter: {
    brief:
      "Session ID or name, then the process name (optional when the session has one process)",
    parse: parseLocalSession,
    placeholder: "session process",
  },
} as const;

const TIMEOUT_FLAG = {
  kind: "parsed",
  parse: textParser(parseTimeout),
  brief: `Give up after N seconds and exit ${EXIT.RUN_TIMEOUT} (0 = wait as long as it takes; defaults to ${DEFAULT_WAIT_TIMEOUT_S} s)`,
  optional: true,
} as const;

/** The session, and the process name when one was given after it. */
function sessionAndName(parts: string[]): {
  session: string;
  name: string | undefined;
} {
  const words = parts.map((part) => part.trim()).filter(Boolean);
  const [first] = words;
  if (!first) {
    throw new ValidationError("Provide a Local session.", "session.id_missing");
  }
  return words.length === 1
    ? { session: first, name: undefined }
    : { session: words.slice(0, -1).join(" "), name: words.at(-1) };
}

function listProcesses(session: string): Promise<ProcessList> {
  return controlJson<ProcessList>(
    `/sessions/${encodeURIComponent(session)}/processes`,
    {},
    { notFound: () => sessionNotFoundError(session) },
  );
}

/**
 * The process `name`, or the session's only process when no name was
 * given. Throws a {@link ResolutionError} when there is none to pick yet.
 */
function pickProcess(
  processes: readonly LocalProcess[],
  session: string,
  name: string | undefined,
): LocalProcess {
  const names = processes.map((process) => process.name);
  if (name === undefined && processes.length > 1) {
    throw new ValidationError(
      `Session "${session}" has several processes (${names.join(", ")}). Name one.`,
      "process",
    );
  }
  const process =
    name === undefined
      ? processes[0]
      : processes.find((candidate) => candidate.name === name);
  if (!process) {
    throw new ResolutionError(
      name === undefined
        ? `A process in Local session "${session}"`
        : `Local process "${name}" in session "${session}"`,
      "not found",
      sentry`local session view ${session}`,
      [
        names.length > 0
          ? `Its processes are ${names.join(", ")}`
          : `Start them with ${sentry`local run --session ${session}`}`,
      ],
    );
  }
  return process;
}

/** An error for a process that exited while `restart` waited for it. */
function exitedError(process: LocalProcess): CliError {
  const how =
    process.signal === undefined
      ? `with code ${process.exitCode ?? "unknown"}`
      : `from ${process.signal}`;
  return new CliError(
    `Process ${process.name} exited ${how}. Fix it, then run ${sentry`local process restart`} again.`,
    EXIT.GENERAL,
  );
}

/**
 * Read the session's processes until `done` returns the process to report,
 * or `failed` says it exited. A session or process that is missing may still
 * appear, so it counts as not done until the timeout; then its error is
 * thrown.
 */
async function poll(
  session: string,
  name: string | undefined,
  timeoutS: number,
  done: (process: LocalProcess) => boolean,
  failed: (process: LocalProcess) => boolean = (process) =>
    process.state === "exited",
): Promise<LocalProcess> {
  const deadline = timeoutS > 0 ? Date.now() + timeoutS * 1000 : Infinity;
  for (;;) {
    let missing: unknown;
    try {
      // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
      const { processes } = await listProcesses(session);
      const process = pickProcess(processes, session, name);
      if (done(process)) {
        return process;
      }
      if (failed(process)) {
        throw exitedError(process);
      }
    } catch (error) {
      if (!(error instanceof ResolutionError)) {
        throw error;
      }
      missing = error;
    }
    if (Date.now() >= deadline) {
      throw missing instanceof ResolutionError
        ? missing
        : new CliError(
            `Timed out after ${timeoutS}s waiting for process ${name ?? `of session ${session}`}.`,
            EXIT.RUN_TIMEOUT,
          );
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

const PROCESS_OUTPUT = {
  human: (data: LocalProcess) => formatLocalControlResult(data),
  schema: LocalProcessSchema,
};

const processRestartCommand = buildCommand({
  ...CONTROL_COMMAND_DEFAULTS,
  docs: {
    brief: "Restart one process of a Local session's run",
    fullDescription:
      "Stop one process that 'sentry local run --session' started, with its\n" +
      "whole process group, and start its command again with the same\n" +
      "environment. The run and its other processes keep going. Returns once\n" +
      "the new process has started.\n\n" +
      "A restarted process that exits later does not end the run; restart it\n" +
      "again once it is fixed.",
  },
  output: PROCESS_OUTPUT,
  parameters: {
    flags: { timeout: TIMEOUT_FLAG },
    positional: PROCESS_POSITIONAL,
  },
  async *func(flags: { readonly timeout?: number }, ...parts: string[]) {
    const { session, name } = sessionAndName(parts);
    const before = pickProcess(
      (await listProcesses(session)).processes,
      session,
      name,
    );
    await controlJson(
      `/sessions/${encodeURIComponent(session)}/processes/${encodeURIComponent(before.name)}/restart`,
      { method: "POST" },
      { notFound: () => sessionNotFoundError(session) },
    );
    const process = await poll(
      session,
      before.name,
      flags.timeout ?? DEFAULT_WAIT_TIMEOUT_S,
      (current) =>
        current.restarts > before.restarts && current.state === "running",
      // Until the run takes the restart, it still reports the old exit.
      (current) =>
        current.restarts > before.restarts && current.state === "exited",
    );
    yield new CommandOutput(process);
  },
});

export const processRoute = buildRouteMap({
  routes: {
    restart: processRestartCommand,
  },
  docs: { brief: "Restart the processes of a Local run" },
});
