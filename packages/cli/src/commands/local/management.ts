/** Local control-plane management and agent query commands. */

import type { InferOutput } from "valibot";
import type { SentryContext } from "../../context.js";
import {
  LocalDaemonStateSchema,
  LocalDaemonStatusSchema,
  LocalDaemonStopSchema,
  LocalEnvelopeListSchema,
  LocalEnvelopeSchema,
  LocalOkSchema,
  LocalProcessListSchema,
  LocalRetentionSchema,
  LocalSessionListSchema,
  LocalSessionSchema,
  LocalSessionViewSchema,
  LocalSessionWithUrlsSchema,
} from "../../generated/output-schemas/local.js";
import { buildCommand } from "../../lib/command.js";
import {
  choiceParser,
  LOCAL_SESSION_TARGET,
  parseLocalSession,
  parseText,
  textParser,
} from "../../lib/completion-target.js";
import { sentry } from "../../lib/app-identity.js";
import {
  CliError,
  EXIT,
  HOST_NOT_LOOPBACK_FIELD,
  ResolutionError,
  ValidationError,
} from "../../lib/errors.js";
import { formatLocalControlResult } from "../../lib/formatters/local.js";
import { formatRelativeTime } from "../../lib/formatters/time-utils.js";
import { commandArg } from "../../lib/formatters/local.js";
import {
  formatLocalEnvelopeList,
  formatLocalProcessList,
  formatLocalSessionList,
} from "../../lib/formatters/local-lists.js";
import {
  CommandOutput,
  type OutputConfig,
} from "../../lib/formatters/output.js";
import { buildRouteMap } from "../../lib/route-map.js";
import {
  type BoundArguments,
  boundArguments,
} from "../../lib/positional-parse.js";
import { joinTextWords, textPositional } from "../../lib/text-positional.js";
import {
  ensureLocalDaemon,
  type LocalDaemonState,
  getRunningLocalDaemon,
  requestLocalDaemon,
  runLocalDaemonForeground,
  waitForLocalDaemonShutdown,
} from "./daemon.js";
import { describeLeftovers, leftoversOf } from "./leftover-apps.js";
import { COMPOSE_STOP_GRACE_MS } from "./stop-app.js";
import { parseTimeout } from "./run.js";
import { DEFAULT_PORT, parsePort } from "./server.js";
import { logger } from "../../lib/logger.js";
import { isProcessRunning } from "../../lib/process-utils.js";
import type {
  LocalDaemonPublicState,
  LocalDaemonStatusSchema as LocalDaemonStatusSchemaSource,
  LocalDaemonStopSchema as LocalDaemonStopSchemaSource,
  LocalEnvelopeListSchema as LocalEnvelopeListSchemaSource,
  LocalEnvelopeSchema as LocalEnvelopeSchemaSource,
  LocalOkSchema as LocalOkSchemaSource,
  LocalProcess,
  LocalSessionListSchema as LocalSessionListSchemaSource,
  LocalSessionViewSchema as LocalSessionViewSchemaSource,
  LocalSessionWithUrlsSchema as LocalSessionWithUrlsSchemaSource,
} from "../../output-schemas/local.js";
import { redactCredentialText } from "../../lib/credential-redaction.js";

import {
  MAX_ENVELOPES_FLAG,
  OPTIONAL_MAX_ENVELOPES_FLAG,
  type RetentionSettings,
} from "./retention-buffer.js";
import { isLoopbackHost, LOOPBACK_HOSTS } from "./loopback.js";
import {
  AMBIGUOUS_SESSION_CODE,
  type LocalSession,
  SESSION_CHOICE_HEADER,
} from "./session-store.js";
import { defaultSessionName, validateSessionName } from "./session-name.js";

type DaemonFlags = {
  readonly foreground: boolean;
  readonly host: string;
  readonly port?: number;
};
type SessionFlags = {
  readonly "max-envelopes": number;
  readonly clientId?: string;
  readonly host: string;
  readonly port?: number;
};
type ControlResult = Record<string, unknown>;

function publicDaemonState({
  host,
  pid,
  port,
  version,
}: LocalDaemonState): LocalDaemonPublicState {
  return { host, pid, port, version };
}

// These commands talk only to the loopback daemon, never to Sentry, so a
// `.sentryclirc` URL is never used and refusing it protects nothing.
export const CONTROL_COMMAND_DEFAULTS = {
  auth: false,
  skipRcUrlCheck: true,
  output: { human: formatLocalControlResult },
} as const;

/** Reject a non-loopback daemon --host as a bad argument, before startup. */
function parseDaemonHost(host: string): string {
  if (!isLoopbackHost(host)) {
    throw new ValidationError(
      "The Local daemon listens only on loopback. Use localhost, 127.0.0.1, or ::1.",
      HOST_NOT_LOOPBACK_FIELD,
    );
  }
  return host;
}

const DAEMON_CONNECTION_FLAGS = {
  host: {
    kind: "parsed",
    parse: choiceParser(LOOPBACK_HOSTS, parseDaemonHost),
    brief: "Loopback host",
    default: "localhost",
  },
  port: {
    kind: "parsed",
    parse: textParser(parsePort),
    brief: `Control-plane port (default: ${DEFAULT_PORT}, or a free port if it is taken)`,
    optional: true,
  },
} as const;

export const SESSION_REFERENCE_POSITIONAL = {
  kind: "array",
  parameter: {
    brief: "Session ID or name",
    parse: parseLocalSession,
    placeholder: "session",
  },
} as const;

/**
 * Options for one control-plane request. `notFound` builds the error for an
 * HTTP 404, which the control plane returns for a missing session, event, or
 * envelope; without it a 404 is a generic request failure.
 */
type ControlOptions = {
  host?: string;
  port?: number;
  notFound?: () => CliError | Promise<CliError>;
};

export async function controlJson<T extends ControlResult = ControlResult>(
  path: string,
  init: RequestInit = {},
  { notFound, ...daemon }: ControlOptions = {},
): Promise<T> {
  const state = await ensureLocalDaemon(daemon);
  const response = await requestLocalDaemon(state, path, init);
  noteSessionChoice(response.headers.get(SESSION_CHOICE_HEADER));
  if (response.status === 404 && notFound) {
    await response.body?.cancel();
    throw await notFound();
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch((error: unknown) => {
      logger.debug("Could not read Local control-plane error details", error);
      return undefined;
    });
    const ambiguous = ambiguousSessionError(body);
    if (ambiguous) {
      throw ambiguous;
    }
    const detail =
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "string"
        ? ` ${redactCredentialText(body.error)}`
        : "";
    throw new CliError(
      `Sentry Local control plane request failed with HTTP ${response.status}.${detail}`,
      1,
    );
  }
  if (response.status === 204 || response.status === 202) {
    return { ok: true } as ControlResult as T;
  }
  return (await response.json()) as T;
}

type SessionChoice = {
  id: string;
  others: { id: string; createdAt: number }[];
  more?: number;
};

/** A session's state and when it started, such as `open, started 4m ago`. */
export function describeSession(state: unknown, createdAt: number): string {
  return `${state === "open" ? "open" : "closed"}, started ${formatRelativeTime(new Date(createdAt).toISOString())}`;
}

function isSessionChoice(value: unknown): value is SessionChoice {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    (!("more" in value) || Number.isInteger(value.more)) &&
    "others" in value &&
    Array.isArray(value.others) &&
    value.others.every(
      (other: unknown) =>
        typeof other === "object" &&
        other !== null &&
        "id" in other &&
        typeof other.id === "string" &&
        "createdAt" in other &&
        Number.isFinite(other.createdAt),
    )
  );
}

/** Sessions already named in a note, so one command says it once. */
const notedSessionChoices = new Set<string>();

/**
 * Say which session a name shared by several open sessions resolved to, so a
 * caller that meant another one can pass its ID.
 */
function noteSessionChoice(header: string | null): void {
  if (!header) {
    return;
  }
  let choice: unknown;
  try {
    choice = JSON.parse(header);
  } catch (error) {
    logger.debug("Could not read the Local session choice", error);
    return;
  }
  if (
    !isSessionChoice(choice) ||
    choice.others.length === 0 ||
    notedSessionChoices.has(choice.id)
  ) {
    return;
  }
  notedSessionChoices.add(choice.id);
  const more = choice.more ?? 0;
  const others = choice.others
    .map(({ id, createdAt }) => `${id} (${describeSession("open", createdAt)})`)
    .join(", ");
  logger.warn(
    `${choice.others.length + more + 1} open sessions share that name; using the newest, ${choice.id}. Pass a session ID to use another: ${others}${more > 0 ? ` and ${more} more` : ""}.`,
  );
}

/** Most matching sessions or events that an ambiguity error lists. */
const AMBIGUOUS_HINT_LIMIT = 10;

/** Hints for the first {@link AMBIGUOUS_HINT_LIMIT} matches, then a count. */
function ambiguityHints(hints: string[]): string[] {
  return hints.length > AMBIGUOUS_HINT_LIMIT
    ? [
        ...hints.slice(0, AMBIGUOUS_HINT_LIMIT),
        `+${hints.length - AMBIGUOUS_HINT_LIMIT} more`,
      ]
    : hints;
}

/** The `sessions` of an ambiguous-name 409 as hints with state and age. */
function sessionHints(sessions: unknown[]): string[] {
  return sessions.flatMap((session) =>
    typeof session === "object" &&
    session !== null &&
    "id" in session &&
    typeof session.id === "string" &&
    "createdAt" in session &&
    typeof session.createdAt === "number" &&
    Number.isFinite(session.createdAt)
      ? [
          `Use session ID ${session.id} (${describeSession("state" in session ? session.state : undefined, session.createdAt)})`,
        ]
      : [],
  );
}

/**
 * Turn the control plane's ambiguous-name 409 into a user-input error. A
 * current daemon returns it when a change such as close names a session that
 * several open sessions share; an older daemon returns it for any lookup.
 * Session labels may repeat, so this is not a CLI failure (CLI-4T6, CLI-4FP).
 */
function ambiguousSessionError(body: unknown): ResolutionError | undefined {
  if (
    typeof body !== "object" ||
    body === null ||
    !("code" in body) ||
    body.code !== AMBIGUOUS_SESSION_CODE ||
    !("reference" in body) ||
    typeof body.reference !== "string"
  ) {
    return;
  }
  const hints =
    "sessions" in body && Array.isArray(body.sessions)
      ? sessionHints(body.sessions)
      : "sessionIds" in body && Array.isArray(body.sessionIds)
        ? body.sessionIds
            .filter((id): id is string => typeof id === "string")
            .map((id) => `Use session ID ${id}`)
        : [];
  return new ResolutionError(
    `Local session name "${redactCredentialText(body.reference)}"`,
    "matches more than one session",
    sentry`local session list`,
    ambiguityHints(hints),
  );
}

/**
 * A session reference that matches no session, open or closed, on the daemon.
 */
export function sessionNotFoundError(reference: string): ResolutionError {
  return new ResolutionError(
    `Local session "${reference}"`,
    "not found",
    sentry`local session list`,
    [
      "Closed sessions are kept for three hours, and every session ends when the Local daemon stops",
    ],
  );
}

/**
 * Error for an envelope lookup that got a 404. The control plane answers 404
 * both for a missing session and for a missing ID inside it, so this checks
 * the session first and throws its error when it is the one gone.
 */
async function envelopeNotFoundError(
  session: string,
  id: string,
): Promise<ResolutionError> {
  await controlJson(
    `/sessions/${encodeURIComponent(session)}`,
    {},
    { notFound: () => sessionNotFoundError(session) },
  );
  return new ResolutionError(
    `Local envelope "${id}"`,
    `not found in session "${session}"`,
    sentry`local envelope list ${commandArg(session)}`,
    [
      `It may have been evicted when the session reached its envelope limit; raise it with ${sentry`local session retention ${session} --max-envelopes <count>`}`,
    ],
  );
}

export function singleReference(parts: string[]): string {
  const reference = parts.join(" ").trim();
  if (!reference) {
    throw new ValidationError(
      "Provide a Local session or envelope ID.",
      "session.id_missing",
    );
  }
  return reference;
}

/** A session that still accepts telemetry, named in `daemon stop` output. */
type CapturingSession = Pick<LocalSession, "id" | "label">;

/**
 * Sessions that still accept telemetry. Stopping the daemon ends them, and
 * their apps keep sending to an address nobody answers. Listing them is best
 * effort, so it never blocks a stop.
 */
async function listCapturingSessions(
  state: LocalDaemonState,
): Promise<CapturingSession[]> {
  try {
    const response = await requestLocalDaemon(state, "/sessions", {
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      logger.debug(`Could not list Local sessions (HTTP ${response.status})`);
      return [];
    }
    const { sessions = [] } = (await response.json()) as {
      sessions?: LocalSession[];
    };
    return sessions
      .filter((session) => session.state === "open")
      .map(({ id, label }) => ({ id, label }));
  } catch (error) {
    logger.debug("Could not list Local sessions before stopping", error);
    return [];
  }
}

/** Warn that stopping the daemon ended sessions whose apps still send to it. */
function warnCapturingSessions(
  action: "Stopped" | "Restarted",
  sessions: CapturingSession[],
): void {
  if (sessions.length === 0) {
    return;
  }
  const count =
    sessions.length === 1
      ? "1 session was"
      : `${sessions.length} sessions were`;
  const names = sessions.map(({ id, label }) => `${label} (${id})`).join(", ");
  logger.warn(
    `${action} the Local daemon while ${count} still capturing: ${names}. Their apps' telemetry is no longer captured; restart their commands to capture again.`,
  );
}

/** Request shutdown and confirm discovery and ownership have been released. */
async function stopLocalDaemon(state: LocalDaemonState): Promise<void> {
  const response = await requestLocalDaemon(state, "/daemon/stop", {
    method: "POST",
    signal: AbortSignal.timeout(5_000),
  }).catch((error: unknown) => {
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      throw new CliError(
        "Timed out requesting Local daemon shutdown; its discovery state has been preserved.",
        1,
      );
    }
    throw error;
  });
  if (!response.ok) {
    throw new CliError(
      `Could not stop the Local daemon (HTTP ${response.status}).`,
      1,
    );
  }
  await waitForLocalDaemonShutdown(state);
}

/** Human and JSON output of `local daemon start` and `restart`. */
const DAEMON_STATE_OUTPUT = {
  human: (data: LocalDaemonPublicState) => formatLocalControlResult(data),
  schema: LocalDaemonStateSchema,
};

const daemonStartCommand = buildCommand({
  docs: { brief: "Start the Local control-plane daemon" },
  ...CONTROL_COMMAND_DEFAULTS,
  output: DAEMON_STATE_OUTPUT,
  parameters: {
    flags: {
      foreground: {
        kind: "boolean",
        brief: "Run in the foreground",
        default: false,
      },
      ...DAEMON_CONNECTION_FLAGS,
    },
  },
  async *func(flags: DaemonFlags) {
    if (flags.foreground) {
      await runLocalDaemonForeground(flags);
      return;
    }
    yield new CommandOutput(publicDaemonState(await ensureLocalDaemon(flags)));
  },
});

const daemonStatusCommand = buildCommand({
  docs: { brief: "Show Local control-plane status" },
  ...CONTROL_COMMAND_DEFAULTS,
  output: {
    human: (data: InferOutput<typeof LocalDaemonStatusSchemaSource>) =>
      formatLocalControlResult(data),
    schema: LocalDaemonStatusSchema,
  },
  parameters: { flags: {} },
  async *func() {
    const daemon = await getRunningLocalDaemon();
    yield new CommandOutput({
      daemon: daemon ? publicDaemonState(daemon) : null,
    });
  },
});

const daemonStopCommand = buildCommand({
  docs: { brief: "Stop the Local control-plane daemon" },
  ...CONTROL_COMMAND_DEFAULTS,
  output: {
    human: (data: InferOutput<typeof LocalDaemonStopSchemaSource>) =>
      formatLocalControlResult(data),
    schema: LocalDaemonStopSchema,
  },
  parameters: { flags: {} },
  async *func() {
    const state = await getRunningLocalDaemon();
    if (!state) {
      yield new CommandOutput({
        stopped: false,
        reason: "not running",
        capturingSessions: [],
      });
      return;
    }
    const capturingSessions = await listCapturingSessions(state);
    await stopLocalDaemon(state);
    warnCapturingSessions("Stopped", capturingSessions);
    yield new CommandOutput({ stopped: true, capturingSessions });
  },
});

const daemonRestartCommand = buildCommand({
  docs: { brief: "Restart the Local control-plane daemon" },
  ...CONTROL_COMMAND_DEFAULTS,
  output: DAEMON_STATE_OUTPUT,
  parameters: { flags: {} },
  async *func() {
    const state = await getRunningLocalDaemon();
    if (state) {
      const capturingSessions = await listCapturingSessions(state);
      await stopLocalDaemon(state);
      warnCapturingSessions("Restarted", capturingSessions);
    }
    yield new CommandOutput(
      publicDaemonState(
        await ensureLocalDaemon(
          state ? { host: state.host, port: state.port } : {},
        ),
      ),
    );
  },
});

/** A session with the URLs and DSN that SDKs and viewers connect to. */
type SessionWithUrls = InferOutput<typeof LocalSessionWithUrlsSchemaSource>;

/** Human and JSON output of `local session create` and `view`. */
const SESSION_WITH_URLS_OUTPUT = {
  human: (data: SessionWithUrls) => formatLocalControlResult(data),
  schema: LocalSessionWithUrlsSchema,
};

const SESSION_VIEW_OUTPUT = {
  human: (data: InferOutput<typeof LocalSessionViewSchemaSource>) =>
    formatLocalControlResult(data),
  schema: LocalSessionViewSchema,
};

const sessionCreateCommand = buildCommand({
  docs: { brief: "Create a Local telemetry session" },
  ...CONTROL_COMMAND_DEFAULTS,
  output: SESSION_WITH_URLS_OUTPUT,
  parameters: {
    flags: {
      clientId: {
        kind: "parsed",
        parse: parseText,
        brief: "Idempotency key for retried agent session creation",
        optional: true,
      },
      ...DAEMON_CONNECTION_FLAGS,
      "max-envelopes": MAX_ENVELOPES_FLAG,
    },
    positional: textPositional({
      placeholder: "name",
      brief: "Session name (default: the directory name)",
    }),
  },
  async *func(this: SentryContext, flags: SessionFlags, ...parts: string[]) {
    const name = joinTextWords(parts);
    const label = name
      ? validateSessionName(name)
      : defaultSessionName(this.cwd);
    yield new CommandOutput(
      await controlJson<SessionWithUrls>(
        "/sessions",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientId: flags.clientId,
            maxEnvelopes: flags["max-envelopes"],
            label,
            cwd: this.cwd,
          }),
        },
        flags,
      ),
    );
  },
});

const sessionListCommand = buildCommand({
  docs: { brief: "List Local telemetry sessions" },
  ...CONTROL_COMMAND_DEFAULTS,
  output: {
    human: (data: InferOutput<typeof LocalSessionListSchemaSource>) =>
      formatLocalSessionList(data),
    schema: LocalSessionListSchema,
  },
  parameters: { flags: {} },
  async *func() {
    yield new CommandOutput(
      await controlJson<InferOutput<typeof LocalSessionListSchemaSource>>(
        "/sessions",
      ),
    );
  },
});

/** Commands that target one session share argument parsing and URL construction. */
function buildSessionCommand<T extends ControlResult>(
  brief: string,
  suffix: string,
  method: "GET" | "POST",
  output: OutputConfig<T>,
): ReturnType<typeof buildCommand> {
  return buildCommand({
    ...CONTROL_COMMAND_DEFAULTS,
    output,
    docs: { brief },
    parameters: { flags: {}, positional: SESSION_REFERENCE_POSITIONAL },
    async *func(_flags, ...parts: string[]) {
      const reference = singleReference(parts);
      yield new CommandOutput(
        await controlJson<T>(
          `/sessions/${encodeURIComponent(reference)}${suffix}`,
          { method },
          { notFound: () => sessionNotFoundError(reference) },
        ),
      );
    },
  });
}

/** The final argument is the envelope ID; the ones before it name the session. */
const envelopeViewCommand = buildCommand({
  ...CONTROL_COMMAND_DEFAULTS,
  output: {
    human: (data: InferOutput<typeof LocalEnvelopeSchemaSource>) =>
      formatLocalControlResult(data),
    schema: LocalEnvelopeSchema,
  },
  docs: { brief: "View a raw Local envelope" },
  parameters: {
    flags: {},
    positional: {
      kind: "array",
      parameter: {
        brief: "Session and envelope ID",
        parse: parseLocalSession,
        placeholder: "session envelope",
      },
    },
  },
  async *func(_flags, ...parts: string[]) {
    const session = parts.slice(0, -1).join(" ").trim();
    const id = parts.at(-1);
    if (!(session && id)) {
      throw new ValidationError(
        "Provide a session and envelope ID.",
        "envelope",
      );
    }
    yield new CommandOutput(
      await controlJson<InferOutput<typeof LocalEnvelopeSchemaSource>>(
        `/sessions/${encodeURIComponent(session)}/envelopes/${encodeURIComponent(id)}`,
        {},
        { notFound: () => envelopeNotFoundError(session, id) },
      ),
    );
  },
});

/** A session and the processes of its runs a command is about, if not all. */
type SessionProcesses = { session: string; names: string[] };

function parseSessionProcesses(raw: readonly string[]): SessionProcesses {
  const [session, ...names] = raw.map((word) => word.trim()).filter(Boolean);
  if (!session) {
    throw new ValidationError("Provide a Local session.", "session.id_missing");
  }
  return { session, names: [...new Set(names)] };
}

/** `<session> [<process>...]`: a session name with spaces needs quotes. */
const sessionProcessesPositional = (brief: string) =>
  boundArguments({
    args: [
      { name: "session" },
      { name: "process", optional: true, variadic: true },
    ],
    brief,
    kind: LOCAL_SESSION_TARGET,
    parse: parseSessionProcesses,
    resolve: (value) => Promise.resolve(value),
  });

const sessionRetentionCommand = buildCommand({
  ...CONTROL_COMMAND_DEFAULTS,
  docs: { brief: "View or change session envelope retention" },
  output: {
    human: (data: RetentionSettings) => formatLocalControlResult(data),
    schema: LocalRetentionSchema,
  },
  parameters: {
    flags: { "max-envelopes": OPTIONAL_MAX_ENVELOPES_FLAG },
    positional: SESSION_REFERENCE_POSITIONAL,
  },
  async *func(
    flags: { readonly "max-envelopes"?: number },
    ...parts: string[]
  ) {
    const reference = singleReference(parts);
    const path = `/sessions/${encodeURIComponent(reference)}/retention`;
    const value = flags["max-envelopes"];
    yield new CommandOutput(
      await controlJson<RetentionSettings>(
        path,
        value === undefined
          ? {}
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ maxEnvelopes: value }),
            },
        { notFound: () => sessionNotFoundError(reference) },
      ),
    );
  },
});

export const daemonRoute = buildRouteMap({
  routes: {
    start: daemonStartCommand,
    status: daemonStatusCommand,
    stop: daemonStopCommand,
    restart: daemonRestartCommand,
  },
  defaultCommand: "status",
  docs: { brief: "Manage the Local control plane" },
});
type ProcessList = { processes: LocalProcess[] };

/** How often `session restart` reads the process states. */
const RESTART_POLL_MS = 200;

/** How long `session restart` waits when --timeout is not set, in seconds. */
const DEFAULT_RESTART_TIMEOUT_S = 30;

/** Longer than a run gives its processes to stop before it kills them. */
const STOP_RUNS_TIMEOUT_MS = COMPOSE_STOP_GRACE_MS + 5000;
const STOP_RUNS_POLL_MS = 50;

function listProcesses(session: string): Promise<ProcessList> {
  return controlJson<ProcessList>(
    `/sessions/${encodeURIComponent(session)}/processes`,
    {},
    { notFound: () => sessionNotFoundError(session) },
  );
}

/** The process `name` of the session. */
function pickProcess(
  processes: readonly LocalProcess[],
  session: string,
  name: string,
): LocalProcess {
  const process = processes.find((candidate) => candidate.name === name);
  if (!process) {
    const names = processes.map((candidate) => candidate.name);
    throw new ResolutionError(
      `Local process "${name}" in session "${session}"`,
      "not found",
      sentry`local session view ${session}`,
      [
        names.length > 0
          ? `Its processes are ${names.join(", ")}`
          : `Start them with ${sentry`local run --session ${commandArg(session)}`}`,
      ],
    );
  }
  return process;
}

/** An error for a process that exited while `restart` waited for it. */
function exitedError(session: string, process: LocalProcess): CliError {
  const how =
    process.signal === undefined
      ? `with code ${process.exitCode ?? "unknown"}`
      : `from ${process.signal}`;
  return new CliError(
    `Process ${process.name} exited ${how}. Fix it, then run ${sentry`local session restart ${commandArg(session)} ${commandArg(process.name)}`} again.`,
    EXIT.GENERAL,
  );
}

/**
 * Read the session's processes until each of `before` has restarted and runs
 * again. Until the run takes a restart, it still reports the process's old
 * state, such as an earlier exit, so only a state after the restart counts.
 */
async function waitForRestarts(
  session: string,
  before: readonly LocalProcess[],
  timeoutS: number,
): Promise<LocalProcess[]> {
  const deadline = timeoutS > 0 ? Date.now() + timeoutS * 1000 : Infinity;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    const { processes } = await listProcesses(session);
    const current = before.map((old) => {
      const process = pickProcess(processes, session, old.name);
      return { process, restarted: process.restarts > old.restarts };
    });
    const exited = current.find(
      ({ process, restarted }) => restarted && process.state === "exited",
    );
    if (exited) {
      throw exitedError(session, exited.process);
    }
    if (
      current.every(
        ({ process, restarted }) => restarted && process.state === "running",
      )
    ) {
      return current.map(({ process }) => process);
    }
    if (Date.now() >= deadline) {
      throw new CliError(
        `Timed out after ${timeoutS}s waiting for session ${session} to restart.`,
        EXIT.RUN_TIMEOUT,
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
  }
}

const sessionRestartCommand = buildCommand({
  ...CONTROL_COMMAND_DEFAULTS,
  docs: {
    brief: "Restart the processes of a Local session's runs",
    fullDescription:
      "Stop the processes that 'sentry local run --session' started, each\n" +
      "with its whole process group, and start their commands again with the\n" +
      "same environment. Name processes to restart only those; the run and\n" +
      "its other processes keep going. The session keeps its name and its\n" +
      "telemetry ('sentry local session reset' clears it). Returns once every\n" +
      "restarted process is running again.\n\n" +
      "A restarted process that exits later does not end the run; restart it\n" +
      "again once it is fixed.",
  },
  output: {
    human: (data: ProcessList) => formatLocalProcessList(data),
    schema: LocalProcessListSchema,
  },
  parameters: {
    flags: {
      timeout: {
        kind: "parsed",
        parse: textParser(parseTimeout),
        brief: `Give up after N seconds and exit ${EXIT.RUN_TIMEOUT} (0 = wait as long as it takes; defaults to ${DEFAULT_RESTART_TIMEOUT_S} s)`,
        optional: true,
      },
    },
    positional: sessionProcessesPositional(
      "Session ID or name, then the processes to restart (all when none are named)",
    ),
  },
  async *func(
    flags: { readonly timeout?: number },
    args: BoundArguments<SessionProcesses, SessionProcesses>,
  ) {
    const { session, names } = await args.resolved;
    const { processes } = await listProcesses(session);
    const before =
      names.length > 0
        ? names.map((name) => pickProcess(processes, session, name))
        : processes;
    if (before.length === 0) {
      throw new ResolutionError(
        `A process in Local session "${session}"`,
        "not found",
        sentry`local run --session ${session} -- <command>`,
      );
    }
    await Promise.all(
      before.map(({ name }) =>
        controlJson(
          `/sessions/${encodeURIComponent(session)}/processes/${encodeURIComponent(name)}/restart`,
          { method: "POST" },
          { notFound: () => sessionNotFoundError(session) },
        ),
      ),
    );
    yield new CommandOutput({
      processes: await waitForRestarts(
        session,
        before,
        flags.timeout ?? DEFAULT_RESTART_TIMEOUT_S,
      ),
    });
  },
});

/** Wait until the background runs `pids` have stopped their processes. */
async function waitForRunsToStop(pids: ReadonlySet<number>): Promise<void> {
  const deadline = Date.now() + STOP_RUNS_TIMEOUT_MS;
  while ([...pids].some(isProcessRunning)) {
    if (Date.now() >= deadline) {
      logger.warn("The session's background run is still stopping.");
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await new Promise((resolve) => setTimeout(resolve, STOP_RUNS_POLL_MS));
  }
}

const sessionCloseCommand = buildCommand({
  ...CONTROL_COMMAND_DEFAULTS,
  docs: {
    brief: "Close a Local telemetry session",
    fullDescription:
      "Close a session. Its telemetry stays readable for three hours.\n\n" +
      "This also stops the processes that 'sentry local run --detach' started\n" +
      "in it, and returns once they have stopped. A run in a terminal keeps\n" +
      "its processes going.",
  },
  output: {
    human: (data: LocalSession) => formatLocalControlResult(data),
    schema: LocalSessionSchema,
  },
  parameters: { flags: {}, positional: SESSION_REFERENCE_POSITIONAL },
  async *func(_flags, ...parts: string[]) {
    const reference = singleReference(parts);
    const path = `/sessions/${encodeURIComponent(reference)}`;
    const notFound = () => sessionNotFoundError(reference);
    const { processes = [] } = await controlJson<
      InferOutput<typeof LocalSessionViewSchemaSource>
    >(path, {}, { notFound });
    const closed = await controlJson<LocalSession>(
      `${path}/close`,
      { method: "POST" },
      { notFound },
    );
    await waitForRunsToStop(
      new Set(processes.flatMap(({ runPid }) => runPid ?? [])),
    );
    const leftovers = leftoversOf(processes);
    if (leftovers.length > 0) {
      logger.warn(describeLeftovers(leftovers));
    }
    yield new CommandOutput(closed);
  },
});

export const sessionRoute = buildRouteMap({
  routes: {
    create: sessionCreateCommand,
    retention: sessionRetentionCommand,
    list: sessionListCommand,
    view: buildSessionCommand(
      "View a Local telemetry session and the processes of its runs",
      "",
      "GET",
      SESSION_VIEW_OUTPUT,
    ),
    close: sessionCloseCommand,
    restart: sessionRestartCommand,
    reset: buildSessionCommand(
      "Clear a Local telemetry session",
      "/reset",
      "POST",
      {
        human: (data: InferOutput<typeof LocalOkSchemaSource>) =>
          formatLocalControlResult(data),
        schema: LocalOkSchema,
      },
    ),
  },
  defaultCommand: "list",
  docs: { brief: "Manage Local telemetry sessions" },
});
export const envelopeRoute = buildRouteMap({
  routes: {
    list: buildSessionCommand(
      "List retained envelopes for a Local session",
      "/envelopes",
      "GET",
      {
        human: (data: InferOutput<typeof LocalEnvelopeListSchemaSource>) =>
          formatLocalEnvelopeList(data),
        schema: LocalEnvelopeListSchema,
      },
    ),
    view: envelopeViewCommand,
  },
  defaultCommand: "list",
  docs: { brief: "Query Local envelopes" },
});
