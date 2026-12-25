import { detectDevCommand } from "../../lib/dev-script.js";
import {
  choiceParser,
  parseBindHost,
  textParser,
} from "../../lib/completion-target.js";
import {
  LOCAL_OVERSIZED_EVENT,
  LOCAL_PROCESS_COMMAND_EVENT,
  LOCAL_SESSION_EVENT,
  type LocalProcessCommand,
} from "./viewer-protocol.js";
export { isHostedUiOrigin } from "./viewer-protocol.js";
import { isLoopbackHost } from "./loopback.js";
import { parseSessionName } from "./session-name.js";
import {
  ALLOWED_ORIGIN_FLAG,
  validateAllowedOriginsScope,
} from "./allowed-origins.js";
import { crashSummary } from "./crash-error.js";

/**
 * sentry local serve
 *
 * Capture what Sentry SDKs send into a session, and tail it until interrupted
 * (Ctrl-C / SIGTERM). Also the parts of a tail and a listener that the other
 * `sentry local` commands share.
 */

import type { Server } from "node:http";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { serve } from "@hono/node-server";
import {
  MAX_DECODED_BYTES,
  receiverEnvelopeId,
  type ReceiverEnvelope,
} from "./receiver-ingest.js";
import type { Hono } from "hono";
import type { SentryContext } from "../../context.js";
import { buildCommand, numberParser } from "../../lib/command.js";
import { PORT_IN_USE_FIELD, ValidationError } from "../../lib/errors.js";
import { bold } from "../../lib/formatters/colors.js";
import type {
  FilterValue,
  FormatValue,
  ReplayTracker,
} from "../../lib/formatters/local.js";
import {
  FILTER_VALUES,
  FORMAT_VALUES,
  printLocalViewerHint,
  createReplayTracker,
  formatItem,
  formatItemJson,
  formatUndecodedEnvelopeLine,
  isItemIncluded,
  SENTRY_CONTENT_TYPE,
} from "../../lib/formatters/local.js";
import { logger, printLine } from "../../lib/logger.js";
import { LocalObservationSchema } from "../../generated/output-schemas/local.js";
import type { LocalObservation } from "../../output-schemas/local.js";
import {
  openLocalUiIfRequested,
  validateOpenHost,
  validateSessionHost,
} from "./ui.js";

import { OPTIONAL_MAX_ENVELOPES_FLAG } from "./retention-buffer.js";
import {
  capturedLines,
  isCapturedOutput,
  tailShowsEnvelope,
} from "./output-capture.js";
import { findProcessCompose } from "./process-compose.js";
import type { TraceLinkEnvelope } from "./trace-links.js";
import { createRecordStream } from "../../lib/record-stream.js";

/** Default port for the local dev server. */
export const DEFAULT_PORT = 8969;

/**
 * Value advertised in the `X-Powered-By` response header.
 *
 * Spotlight clients (the desktop app, the browser overlay) probe `/health` and
 * treat a sidecar as present only when this exact header value comes back —
 * without it they assume
 * no sidecar is running, try to start their own on the same port, fail with
 * EADDRINUSE, and report "not connected" even though this server is happily
 * receiving envelopes.
 */
export const SERVER_IDENTIFIER = "spotlight-by-sentry";

/** Trailing carriage return — stripped from SSE lines. */
const CR_RE = /\r$/;

/** Maximum ingest body size (10 MB). Rejects oversized payloads early. */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

/** Shortest gap between two oversized-envelope warnings in one terminal. */
const OVERSIZED_WARNING_INTERVAL_MS = 5000;

/** Warns about envelopes rejected as too large (HTTP 413). */
type OversizedEnvelopeWarning = {
  /** Report one rejected envelope. */
  warn: () => void;
  /** Print the count of envelopes held back since the last line, if any. */
  flush: () => void;
};

/**
 * Warn about envelopes rejected as too large (HTTP 413). SDKs drop them
 * without retrying, so this is the only sign they were lost. The first one
 * prints right away; more within {@link OVERSIZED_WARNING_INTERVAL_MS} are
 * counted and printed as one line when the interval ends.
 */
function createOversizedEnvelopeWarning(): OversizedEnvelopeWarning {
  const limit = `${MAX_BODY_BYTES / 1024 / 1024} MiB ingest limit (${MAX_DECODED_BYTES / 1024 / 1024} MiB decompressed)`;
  let quietUntil = Number.NEGATIVE_INFINITY;
  let held = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (held === 0) return;
    const count = held;
    held = 0;
    quietUntil = Date.now() + OVERSIZED_WARNING_INTERVAL_MS;
    logger.warn(
      `Dropped ${count} more ${count === 1 ? "envelope" : "envelopes"} over the ${limit}.`,
    );
  };

  const warn = () => {
    const now = Date.now();
    if (now < quietUntil) {
      held += 1;
      if (timer === undefined) {
        timer = setTimeout(flush, quietUntil - now);
        // A pending count must never keep the CLI alive.
        timer.unref();
      }
      return;
    }
    quietUntil = now + OVERSIZED_WARNING_INTERVAL_MS;
    logger.warn(
      `Dropped an envelope over the ${limit}. SDKs do not retry it, so its events are lost.`,
    );
  };

  return { warn, flush };
}

/**
 * Parse and validate a `--format` value.
 * Accepts: human, json.
 */
export function parseFormat(value: string): FormatValue {
  const lower = value.toLowerCase();
  if (!FORMAT_VALUES.includes(lower as FormatValue)) {
    throw new ValidationError(
      `Invalid format "${value}". Valid values: ${FORMAT_VALUES.join(", ")}`,
      "format",
    );
  }
  return lower as FormatValue;
}

/**
 * Parse and validate a `--filter` value.
 * Accepts the canonical names: error, transaction, logger.
 */
function parseFilter(value: string): FilterValue {
  const lower = value.toLowerCase();
  if (!FILTER_VALUES.includes(lower as FilterValue)) {
    throw new ValidationError(
      `Invalid filter "${value}". Valid values: ${FILTER_VALUES.join(", ")}`,
      "filter",
    );
  }
  return lower as FilterValue;
}

type LocalFlags = {
  /** Omitted unless the user passed `--port`; serve then uses {@link DEFAULT_PORT}. */
  readonly port?: number;
  readonly host: string;
  readonly quiet: boolean;
  readonly filter: FilterValue[];
  /** Set from `-F json` too, like `info --config-status-json` does */
  json: boolean;
  readonly fields?: string[];
  /** Hidden: `-F json` is `--json`. */
  readonly format: FormatValue;
  readonly attributes: boolean;
  readonly open: boolean;
  readonly session?: string;
  readonly "max-envelopes"?: number;
  readonly "allowed-origin"?: readonly string[];
};

/**
 * A bare `sentry local` runs the project's dev command, as `sentry local run`
 * does, when it detects one; otherwise it serves. `--quiet` has no `run`
 * spelling, so it keeps serving. An explicit `local serve` always serves.
 *
 * @returns Whether the dev command ran
 */
export async function runsDetectedCommand(
  context: SentryContext,
  flags: LocalFlags,
): Promise<boolean> {
  const prefix = context.commandPrefix;
  if (flags.quiet || prefix?.at(-1) !== "local") {
    return false;
  }
  if (
    !(findProcessCompose(context.cwd) || (await detectDevCommand(context.cwd)))
  ) {
    return false;
  }
  // run.ts imports this file
  const { runCommand } = await import("./run.js");
  const run = (await runCommand.loader()) as unknown as (
    this: SentryContext,
    runFlags: object,
  ) => Promise<void>;
  await run.call(context, {
    ...flags,
    verify: false,
    timeout: 0,
    "capture-output": false,
  });
  return true;
}

/**
 * Validate a port number from `--port`.
 *
 * Hard-fails on out-of-range values so users get a clean error rather than
 * a `listen EADDRNOTAVAIL` from the kernel.
 */
export function parsePort(value: string): number {
  const port = numberParser(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new ValidationError(
      `Invalid port: ${value}. Must be an integer between 0 and 65535.`,
      "port",
    );
  }
  return port;
}

export { isLoopbackHost } from "./loopback.js";

/**
 * Build a subscriber callback that serializes envelopes to an SSE stream.
 *
 * @param stream - Hono SSE stream to write to
 * @param useBase64 - Whether the client requested the `;base64` event-type
 *   suffix (via `?base64` on `/stream`). Spotlight UI clients use the suffix
 *   to pick their decode path, so it must be echoed back or they drop events.
 */
export function buildSSEHandler(
  stream: {
    writeSSE: (event: {
      id?: string;
      event?: string;
      data: string;
    }) => Promise<void>;
  },
  useBase64 = false,
) {
  const base64Indicator = useBase64 ? ";base64" : "";
  return (container: ReceiverEnvelope) => {
    try {
      const envelopeId = receiverEnvelopeId(container);
      const parsed = container.getParsedEnvelope();
      let data: string;
      try {
        data = parsed
          ? JSON.stringify(parsed.envelope)
          : container.getData().toString("utf8");
      } catch {
        logger.debug(
          "Local receiver is streaming raw data because decoded JSON could not serialize.",
        );
        data = container.getData().toString("utf8");
      }
      stream
        .writeSSE({
          ...(envelopeId ? { id: envelopeId } : {}),
          event: `${container.getContentType()}${base64Indicator}`,
          data,
        })
        .catch((err: unknown) => {
          logger.debug(
            `SSE write failed (client likely disconnected): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });
    } catch (err) {
      logger.debug(
        `SSE serialize failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };
}

/** Stop a server, closing keep-alive sockets such as SSE readers. */
export function shutdownServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

/**
 * Error for a listener port that another process holds. It is the user's
 * setup, not a CLI bug, so error reporting silences its field.
 */
export function portInUseError(
  port: number,
  holder = "another process",
): ValidationError {
  return new ValidationError(
    `Port ${port} is already in use by ${holder}. Stop it, or pass --port to use a different port.`,
    PORT_IN_USE_FIELD,
  );
}

/** Maximum retries on EADDRINUSE before giving up. */
const MAX_PORT_RETRIES = 3;

/** Delay between EADDRINUSE retries in milliseconds. */
const PORT_RETRY_DELAY_MS = 5000;

/** Maximum time spent waiting between listen attempts. */
export const PORT_RETRY_TIMEOUT_MS = MAX_PORT_RETRIES * PORT_RETRY_DELAY_MS;

/**
 * Try to start the HTTP server, retrying with backoff on EADDRINUSE.
 *
 * Retries up to `retries` times ({@link MAX_PORT_RETRIES} by default) with a
 * {@link PORT_RETRY_DELAY_MS} delay between attempts. Pass `retries: 0` to
 * fail on the first EADDRINUSE.
 */
export function tryListen(
  app: Hono,
  port: number,
  hostname: string,
  { retries = MAX_PORT_RETRIES }: { retries?: number } = {},
): Promise<{ server: Server; port: number }> {
  let attempts = 0;

  const attempt = (): Promise<{ server: Server; port: number }> =>
    new Promise((resolve, reject) => {
      const server = serve({
        fetch: app.fetch,
        port,
        hostname,
      }) as unknown as Server;

      server.once("listening", () => {
        const addr = server.address();
        const boundPort = typeof addr === "object" && addr ? addr.port : port;
        resolve({ server, port: boundPort });
      });
      server.once("error", (err: NodeJS.ErrnoException) => {
        server.close();
        if (err.code === "EADDRINUSE") {
          attempts += 1;
          if (attempts > retries) {
            reject(portInUseError(port));
            return;
          }
          logger.warn(
            `Port ${port} is in use, retrying in ${PORT_RETRY_DELAY_MS / 1000}s (attempt ${attempts}/${retries})...`,
          );
          resolve(sleep(PORT_RETRY_DELAY_MS).then(attempt));
          return;
        }
        reject(err);
      });
    });

  return attempt();
}

/**
 * Ask `${url}/health` who holds the port:
 * - `none`: the connection was refused, so nothing listens there, or the
 *   address cannot be reached at all, which the bind then reports itself.
 * - `daemon`: a Sentry Local daemon.
 * - `receiver`: a Local or Spotlight receiver, which sends the
 *   {@link SERVER_IDENTIFIER} header even on an error status.
 * - `foreign`: any other HTTP server, including one whose `/health`
 *   redirects, since the probe does not follow redirects.
 * - `unresponsive`: something accepted the connection but gave no HTTP
 *   answer in time: a silent or slow listener, a non-HTTP or TLS server.
 *
 * Port 0 asks the OS for a free port, so nothing holds it and it is not
 * probed. When fetch fails some other way, such as a port that fetch refuses
 * to dial ("bad port"), a plain TCP connect decides whether anything listens.
 */
export async function probeLocalHealth(
  url: string,
  timeoutMs: number,
): Promise<"none" | "daemon" | "receiver" | "foreign" | "unresponsive"> {
  const { hostname, port } = new URL(url);
  if (port === "0") return "none";
  let res: Response;
  try {
    res = await fetch(`${url}/health`, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    if (
      NO_HOLDER_CODES.has(fetchCauseCode(err)) ||
      (!timedOut &&
        !(await acceptsTcpConnection(hostname, Number(port || 80), timeoutMs)))
    ) {
      logger.debug(`No existing server at ${url}`, message);
      return "none";
    }
    logger.debug(`Server at ${url} gave no HTTP answer to /health`, message);
    return "unresponsive";
  }
  await res.body?.cancel();
  if (res.headers.get("X-Sentry-Local-Mode") === "daemon") return "daemon";
  if (res.headers.get("X-Powered-By") !== SERVER_IDENTIFIER) {
    logger.debug(
      `Server at ${url} answered /health with HTTP ${res.status} and is not a receiver`,
    );
    return "foreign";
  }
  if (!res.ok) {
    logger.debug(
      `Receiver at ${url} answered /health with HTTP ${res.status}; attaching anyway`,
    );
  }
  return "receiver";
}

/** Mutable state for the SSE line parser. */
type SSEParserState = {
  eventType: string;
  dataLines: string[];
  id: string;
};

/** Process a single SSE line, dispatching complete events via callback. */
export function feedSSELine(
  line: string,
  state: SSEParserState,
  onEvent: (type: string, data: string, id: string) => void,
): void {
  if (line.startsWith("event:")) {
    const value = line.slice(6);
    state.eventType = value.startsWith(" ") ? value.slice(1) : value;
  } else if (line.startsWith("data:")) {
    const value = line.slice(5);
    state.dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
  } else if (line.startsWith("id:")) {
    const value = line.slice(3);
    state.id = value.startsWith(" ") ? value.slice(1) : value;
  } else if (line === "" && state.dataLines.length > 0) {
    onEvent(state.eventType, state.dataLines.join("\n"), state.id);
    state.eventType = "";
    state.dataLines = [];
    state.id = "";
  }
}

/** Maximum SSE reconnection attempts before giving up. */
const SSE_MAX_RECONNECTS = 10;

/** Initial delay between SSE reconnection attempts (doubles each retry). */
const SSE_INITIAL_RETRY_MS = 1000;

/** Maximum delay between SSE reconnection attempts. */
const SSE_MAX_RETRY_MS = 30_000;

/** How `local tail` reads a session, unlike a tail that captures into it. */
type SessionReader = {
  /** Takes each human line; without a reader they go to stderr. */
  onLine: (line: string) => void;
  /** What to show before a line the app printed, given its process name. */
  outputPrefix: (process: string) => string;
  /** Stop after the envelopes the session holds, also when it's open. */
  once: boolean;
};

/** Options for consuming an SSE stream. */
export type ConsumeSSEOptions = {
  /** The session's stream URL. */
  streamUrl: string;
  activeFilters: ReadonlySet<FilterValue>;
  signal: AbortSignal;
  quiet?: boolean;
  useJson?: boolean;
  /** Takes each JSON record, for the command to yield. */
  onRecord?: JsonOutput["onRecord"];
  showAttributes?: boolean;
  /** Called with each decoded envelope, even when {@link quiet}. */
  onEnvelope?: ((envelope: TraceLinkEnvelope) => void) | undefined;
  /** Called with each command the daemon sends the run that holds a lease. */
  onProcessCommand?: ((command: LocalProcessCommand) => void) | undefined;
  /** Set to show what the app printed, too, and maybe stop after the replay. */
  reader?: SessionReader | undefined;
};

/** Check whether an error is an abort signal. */
function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

/**
 * Connect failures that mean nothing can hold the port: it was refused, the
 * host does not resolve, or the address is unreachable or not local. The
 * bind gives the accurate error for a bad --host, not "port in use".
 */
const NO_HOLDER_CODES = new Set<string | undefined>([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EADDRNOTAVAIL",
]);

/** Whether anything accepts a TCP connection at `hostname`:`port`. */
function acceptsTcpConnection(
  hostname: string,
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({
      host: hostname.replace(/^\[(.*)\]$/, "$1"),
      port,
      timeout: timeoutMs,
    });
    const done = (accepted: boolean) => {
      socket.destroy();
      resolve(accepted);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });
}

/** The `code` of a failed `fetch`'s cause, such as `ECONNREFUSED`. */
function fetchCauseCode(err: unknown): string | undefined {
  const cause = err instanceof Error ? err.cause : undefined;
  return cause instanceof Error &&
    "code" in cause &&
    typeof cause.code === "string"
    ? cause.code
    : undefined;
}

/** Whether a failed `fetch` found nothing listening at the address. */
export function isConnectionRefused(err: unknown): boolean {
  return fetchCauseCode(err) === "ECONNREFUSED";
}

/** Sleep with abort support, suppressing abort errors. */
async function sleepUnlessAborted(
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  try {
    await sleep(ms, undefined, { signal });
  } catch (err) {
    if (!isAbortError(err)) {
      throw err;
    }
  }
}

/**
 * Consume SSE events from an upstream server and print them.
 *
 * Reconnects automatically on connection loss with exponential backoff,
 * using `Last-Event-ID` to resume from where the stream left off.
 */
export async function consumeSSE(opts: ConsumeSSEOptions): Promise<void> {
  const oversized = createOversizedEnvelopeWarning();
  try {
    await consumeSSEWithWarning(opts, oversized.warn);
  } finally {
    // The tail is ending, so print any count still waiting for its interval.
    oversized.flush();
  }
}

async function consumeSSEWithWarning(
  opts: ConsumeSSEOptions,
  warnOversized: () => void,
): Promise<void> {
  const {
    streamUrl,
    activeFilters,
    signal,
    quiet = false,
    useJson = false,
    onRecord,
    showAttributes = false,
    onEnvelope,
    onProcessCommand,
    reader,
  } = opts;
  let lastEventId: string | undefined;
  let retries = 0;
  let retryDelay = SSE_INITIAL_RETRY_MS;
  let hasConnectedBefore = false;
  // Reconnects resume the same tail, so a replay already shown stays shown.
  const replays = createReplayTracker();

  while (!signal.aborted) {
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    const result = await attemptSSEConnection({
      streamUrl,
      activeFilters,
      signal,
      quiet,
      useJson,
      onRecord,
      showAttributes,
      replays,
      onEnvelope,
      onProcessCommand,
      reader,
      lastEventId,
      onId: (id) => {
        lastEventId = id;
      },
      onOversized: warnOversized,
    });

    // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort during the await; TS keeps the loop condition's narrowing
    if (signal.aborted || result === "retained") {
      return;
    }
    // A daemon keeps sessions in memory, so once it stops, this session can
    // never come back: retrying would only print reconnect lines forever
    // while the app sends telemetry nowhere.
    if (hasConnectedBefore && result === "session-gone") {
      logger.warn(
        reader
          ? "The Local daemon stopped or restarted, so this session is gone."
          : "The Local daemon stopped or restarted, so this session is no longer capturing telemetry. Restart this command to capture into a new session.",
      );
      return;
    }
    // On the first attempt, both "no-connection" (HTTP error/no body) and
    // "error" (network failure) are fatal — the server doesn't exist.
    // After a previous successful connection, retry on any failure since
    // the server may be restarting.
    if (!hasConnectedBefore && result !== "connected-then-lost") {
      // `/health` answered but `/stream` never opened, so nothing will ever
      // be printed. Say so — `local run` keeps the child process going, and
      // without this it just looks like events stopped arriving.
      logger.warn(`Could not attach to the event stream at ${streamUrl}`);
      return;
    }
    // Reset backoff after a successful connection that later dropped,
    // so transient disconnects don't permanently exhaust the retry budget.
    if (result === "connected-then-lost") {
      hasConnectedBefore = true;
      retries = 0;
      retryDelay = SSE_INITIAL_RETRY_MS;
    }
    retries += 1;
    if (retries > SSE_MAX_RECONNECTS) {
      logger.warn(
        `SSE connection lost after ${SSE_MAX_RECONNECTS} reconnection attempts`,
      );
      return;
    }
    logger.info(
      `SSE connection lost, reconnecting in ${retryDelay / 1000}s...`,
    );
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await sleepUnlessAborted(retryDelay, signal);
    retryDelay = Math.min(retryDelay * 2, SSE_MAX_RETRY_MS);
  }
}

/**
 * Attempt a single SSE connection. Returns:
 * - `"no-connection"` if the server couldn't be reached or aborted
 * - `"connected-then-lost"` if a connection was established (got HTTP 200)
 *   but the stream ended or errored — eligible for reconnection
 * - `"retained"` after a session's final lifecycle message — never reconnect
 * - `"session-gone"` for a daemon session stream whose daemon refuses
 *   connections or no longer knows the session (HTTP 404)
 */
async function attemptSSEConnection(
  opts: ConsumeSSEOnceOptions,
): Promise<
  "no-connection" | "connected-then-lost" | "retained" | "session-gone"
> {
  const conn = { wasConnected: false };
  const augmented = {
    ...opts,
    onConnected: () => {
      conn.wasConnected = true;
    },
  };
  try {
    const completed = await consumeSSEOnce(augmented);
    if (completed === "retained" || completed === "session-gone")
      return completed;
    return completed ? "connected-then-lost" : "no-connection";
  } catch (err: unknown) {
    if (isAbortError(err) || opts.signal.aborted) {
      return "no-connection";
    }
    logger.debug(
      `SSE error: ${err instanceof Error ? err.message : String(err)}`,
    );
    if (!conn.wasConnected && isConnectionRefused(err)) {
      return "session-gone";
    }
    // If we got a 200 response before the error, the connection existed
    // and is worth retrying. Otherwise, the server is unreachable.
    return conn.wasConnected ? "connected-then-lost" : "no-connection";
  }
}

/** Options for a single SSE connection attempt. */
type ConsumeSSEOnceOptions = {
  streamUrl: string;
  activeFilters: ReadonlySet<FilterValue>;
  signal: AbortSignal;
  quiet: boolean;
  useJson: boolean;
  onRecord: ConsumeSSEOptions["onRecord"];
  showAttributes: boolean;
  /** The replays this tail has printed, kept across reconnects. */
  replays: ReplayTracker;
  onEnvelope: ConsumeSSEOptions["onEnvelope"];
  onProcessCommand: ConsumeSSEOptions["onProcessCommand"];
  reader: ConsumeSSEOptions["reader"];
  lastEventId: string | undefined;
  onId: (id: string) => void;
  /** Called when the receiver rejects an envelope as too large. */
  onOversized: () => void;
  /** Called when the HTTP response is received (200 OK with body). */
  onConnected?: () => void;
};

/**
 * Single SSE connection attempt. Returns `true` if a connection was
 * established (received a 200 response), `false` if it never connected,
 * `"retained"` when the session closes after replay, and `"session-gone"`
 * when a daemon session stream answers 404. Quiet tails still parse
 * lifecycle metadata so closing capture terminates them without reconnecting.
 */
async function consumeSSEOnce(
  opts: ConsumeSSEOnceOptions,
): Promise<boolean | "retained" | "session-gone"> {
  const {
    activeFilters,
    signal,
    quiet,
    useJson,
    onRecord,
    showAttributes,
    replays,
    onEnvelope,
    onProcessCommand,
    reader,
    lastEventId,
    onId,
    onOversized,
    onConnected,
  } = opts;
  const headers: Record<string, string> = { Accept: "text/event-stream" };
  if (lastEventId) {
    headers["Last-Event-ID"] = lastEventId;
  }
  const res = await fetch(opts.streamUrl, {
    headers,
    signal,
  });
  if (!res.ok) {
    if (res.status === 404) {
      logger.debug("The Local session stream returned HTTP 404");
      return "session-gone";
    }
    logger.warn(`SSE stream returned HTTP ${res.status}`);
    return false;
  }
  if (!res.body) {
    logger.debug("SSE stream returned 200 with no body");
    return false;
  }
  // Signal that we have a live connection — the caller uses this to
  // decide whether mid-stream errors are worth retrying.
  onConnected?.();

  const decoder = new TextDecoder();
  const state: SSEParserState = { eventType: "", dataLines: [], id: "" };
  let retained = false as boolean;
  const onEvent = (type: string, data: string, id: string) => {
    if (id) {
      onId(id);
    }
    if (type === LOCAL_SESSION_EVENT) {
      // The first one ends the replay, also on an open session.
      if (reader?.once) {
        retained = true;
        return;
      }
      try {
        const event: unknown = JSON.parse(data);
        if (
          typeof event === "object" &&
          event !== null &&
          "state" in event &&
          event.state === "retained" &&
          !("action" in event && event.action === "reset")
        )
          retained = true;
      } catch {
        logger.debug("Ignoring invalid Local session lifecycle event.");
      }
    } else if (type === LOCAL_OVERSIZED_EVENT) {
      onOversized();
    } else if (type === LOCAL_PROCESS_COMMAND_EVENT) {
      notifyProcessCommand(data, onProcessCommand);
    } else if (type === SENTRY_CONTENT_TYPE) {
      if (onEnvelope) {
        notifyEnvelope(data, onEnvelope);
      }
      if (!quiet) {
        processSSEEvent(
          data,
          activeFilters,
          {
            useJson,
            onRecord,
            onLine: reader?.onLine,
            outputPrefix: reader?.outputPrefix,
          },
          showAttributes,
          replays,
        );
      }
    }
  };

  let partial = "";
  for await (const chunk of res.body) {
    const text =
      partial + decoder.decode(chunk as Uint8Array, { stream: true });
    const lines = text.split("\n");
    partial = lines.pop() ?? "";
    for (const rawLine of lines) {
      feedSSELine(rawLine.replace(CR_RE, ""), state, onEvent);
      if (retained) return "retained";
    }
  }
  if (partial) {
    feedSSELine(partial.replace(CR_RE, ""), state, onEvent);
  }
  return retained ? "retained" : true;
}

/** Hand a daemon command to `onProcessCommand`; skip one this CLI can't read. */
function notifyProcessCommand(
  data: string,
  onProcessCommand: ConsumeSSEOptions["onProcessCommand"],
): void {
  let command: unknown;
  try {
    command = JSON.parse(data);
  } catch {
    logger.debug("Skipping a Local process command that is not JSON");
    return;
  }
  if (
    typeof command === "object" &&
    command !== null &&
    "action" in command &&
    command.action === "restart" &&
    "name" in command &&
    typeof command.name === "string"
  ) {
    onProcessCommand?.({ action: "restart", name: command.name });
  }
}

/** Hand a decoded SSE envelope to `onEnvelope`; skip one that isn't JSON. */
function notifyEnvelope(
  data: string,
  onEnvelope: (envelope: TraceLinkEnvelope) => void,
): void {
  let envelope: unknown;
  try {
    envelope = JSON.parse(data);
  } catch {
    logger.debug("Skipping an SSE envelope that is not JSON");
    return;
  }
  if (Array.isArray(envelope) && Array.isArray(envelope[1])) {
    onEnvelope(envelope as unknown as TraceLinkEnvelope);
  }
}

/** Parse and format a single SSE data payload from upstream. */
function processSSEEvent(
  data: string,
  activeFilters: ReadonlySet<FilterValue>,
  output: JsonOutput,
  showAttributes: boolean,
  replays: ReplayTracker,
): void {
  const { useJson, outputPrefix } = output;
  let envelope: [Record<string, unknown>, [{ type?: string }, unknown][]];
  try {
    envelope = JSON.parse(data) as typeof envelope;
  } catch (error) {
    logger.debug("Could not decode an envelope", error);
    if (!useJson && activeFilters.size === 0) {
      writeTailLine(formatUndecodedEnvelopeLine(), output);
    }
    return;
  }
  try {
    const [header, items] = envelope;
    if (!tailShowsEnvelope(header, useJson || outputPrefix !== undefined)) {
      return;
    }
    for (const [itemHeader, itemPayload] of items) {
      const payload = itemPayload as Record<string, unknown>;
      if (!isItemIncluded(itemHeader.type, activeFilters, payload)) {
        continue;
      }
      const lines = useJson
        ? formatItemJson(
            itemHeader.type,
            payload,
            header,
            showAttributes,
            itemHeader,
          )
        : outputPrefix && isCapturedOutput(header) && itemHeader.type === "log"
          ? capturedLines(payload, outputPrefix)
          : formatItem(
              itemHeader.type,
              isCapturedOutput(header) ? crashSummary(payload) : payload,
              header,
              itemHeader.type ?? "envelope",
              { showAttributes, replays },
            );
      for (const line of lines) {
        writeTailLine(line, output);
      }
    }
  } catch (err) {
    logger.debug(
      `Failed to parse SSE event: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Whether a tail writes JSON records, and where it sends them. */
export type JsonOutput = {
  readonly useJson: boolean;
  /** Takes each JSON record, for the command to yield. */
  readonly onRecord?: ((record: LocalObservation) => void) | undefined;
  /** Takes each human line instead of stderr. */
  readonly onLine?: ((line: string) => void) | undefined;
  /** Set to show the lines the app printed, each after this for its process. */
  readonly outputPrefix?: ((process: string) => string) | undefined;
};

/**
 * Write a human tail line to `onLine` or stderr, or hand a JSON record to `onRecord`.
 * The JSON formatters serialize and sanitize each record, so parsing the
 * line back gives exactly the versioned record `-F json` always wrote.
 */
export function writeTailLine(
  line: string,
  { useJson, onRecord, onLine = printLine }: JsonOutput,
): void {
  if (useJson) {
    onRecord?.(JSON.parse(line) as LocalObservation);
  } else {
    onLine(line);
  }
}

/**
 * The output of a local tail: `--json`, `--fields`, and the record fields in
 * `--help`. Only JSON records are yielded; the human tail writes its lines
 * to stderr as envelopes arrive, so `human` never runs.
 */
export const LOCAL_TAIL_OUTPUT = {
  human: (_record: LocalObservation) => "",
  schema: LocalObservationSchema,
};

/**
 * `--format`, hidden: `-F json` streamed NDJSON before `--json` did. Scripts
 * still pass it, and so does the Spotlight forwarder, which also runs older
 * `sentry` versions that have no `--json` here.
 */
export const LOCAL_FORMAT_FLAG = {
  kind: "parsed",
  parse: choiceParser(FORMAT_VALUES, parseFormat),
  brief: "Output format: human (default) or json (same as --json)",
  default: "human",
  hidden: true,
} as const;

/** `--filter`, shared by the commands that tail. */
export const LOCAL_FILTER_FLAG = {
  kind: "parsed",
  parse: choiceParser(FILTER_VALUES, parseFilter),
  brief:
    "Only show items of this type (repeatable: error, transaction, log, ai)",
  variadic: true,
  optional: true,
} as const;

/** `--attributes`, shared by the commands that tail. */
export const LOCAL_ATTRIBUTES_FLAG = {
  kind: "boolean",
  brief:
    "Also show SDK attributes, under each transaction, span and log or in JSON",
  default: false,
} as const;

export const serverCommand = buildCommand({
  docs: {
    brief: "Start the local dev server and tail events",
    fullDescription:
      "Start a local development server that captures envelopes from\n" +
      "Sentry SDKs in your dev stack and tails them to the terminal.\n\n" +
      "Events stay in a session for three hours after it stops. With\n" +
      "--host 0.0.0.0 or --allowed-origin, the session ends with the command.\n" +
      "Use --open to launch the Sentry Local UI.\n\n" +
      "A bare `sentry local` runs the project's dev command instead, as\n" +
      "`sentry local run` does, when it detects one. --quiet always serves.\n\n" +
      "Use --json to stream versioned JSON records to stdout for scripts\n" +
      "and agents: one per line when piped, pretty-printed on a terminal.\n\n" +
      "Press Ctrl-C to stop.",
    examples: [
      {
        description: "Start the server and tail events",
        run: "local serve",
      },
      { description: "Use a custom port", run: "local serve --port 9000" },
      {
        description: "Receive into a session with a name of its own",
        run: "local serve --session worker",
      },
      {
        description: "Only show errors and logs (filter out transactions)",
        run: "local serve -f error -f log",
      },
      {
        description: "Only show AI/agent spans",
        run: "local serve -f ai",
      },
      {
        description: "Suppress per-envelope tail output",
        run: "local serve --quiet",
      },
      {
        description: "Stream JSON records for scripts and agents",
        run: "local serve --json",
      },
      {
        description:
          "Let pages of a custom origin send to a hard-coded localhost:8969",
        run: "local serve -A https://myapp.local",
      },
      {
        description: "Start the server and open the Sentry Local UI",
        run: "local serve --open",
      },
    ],
  },
  output: LOCAL_TAIL_OUTPUT,
  parameters: {
    flags: {
      port: {
        kind: "parsed",
        parse: textParser(parsePort),
        brief: `Port to listen on (default: ${DEFAULT_PORT})`,
        optional: true,
      },
      host: {
        kind: "parsed",
        parse: parseBindHost,
        brief:
          "Hostname to bind to; with 0.0.0.0, other machines can read the events",
        default: "localhost",
      },
      quiet: {
        kind: "boolean",
        brief: "Suppress per-envelope tail output",
        default: false,
      },
      filter: LOCAL_FILTER_FLAG,
      format: LOCAL_FORMAT_FLAG,
      attributes: LOCAL_ATTRIBUTES_FLAG,
      open: {
        kind: "boolean",
        brief: "Open Sentry Local UI in the browser",
        default: false,
      },
      "max-envelopes": OPTIONAL_MAX_ENVELOPES_FLAG,
      "allowed-origin": ALLOWED_ORIGIN_FLAG,
      session: {
        kind: "parsed",
        parse: parseSessionName,
        brief:
          "Capture into the open session with this name, or create one (default: the directory name)",
        optional: true,
      },
    },
    aliases: {
      p: "port",
      H: "host",
      q: "quiet",
      f: "filter",
      F: "format",
      a: "attributes",
      o: "open",
      A: "allowed-origin",
    },
  },
  auth: false,
  // This sends nothing to Sentry, so a `.sentryclirc` URL is never used.
  skipRcUrlCheck: true,
  streams: true,
  async *func(this: SentryContext, flags: LocalFlags) {
    if (await runsDetectedCommand(this, flags)) {
      return;
    }
    // `-F json` is the hidden spelling of `--json` from before it existed.
    if (flags.format === "json") {
      flags.json = true;
    }
    const useJson = flags.json;
    const records = createRecordStream<LocalObservation>();
    validateOpenHost(flags.open, flags.host);
    validateSessionHost(flags.session, flags.host);
    validateAllowedOriginsScope(flags["allowed-origin"], flags.session);
    const activeFilters = new Set(flags.filter);

    // Join the open session with this name and hold a lease, so serve never
    // closes a session a run still uses.
    const { joinCommandSession } = await import("./command-session.js");
    const { listenOtlpPort, OTLP_HTTP_PORT } = await import("./otlp-port.js");
    const { createSessionListener } = await import("./session-listener.js");
    const { leasedStreamUrl } = await import("./daemon.js");
    const session = await joinCommandSession(flags, this.cwd, { reads: true });
    const { origin } = new URL(session.streamUrl);
    const address = session.listenUrl ?? origin;
    const controller = new AbortController();
    const otlpUrl = await listenOtlpPort(
      createSessionListener(session, {
        host: flags.host,
        reads: false,
        allowedOrigins: flags["allowed-origin"],
      }),
      controller.signal,
      flags.host,
    );
    logger.info(
      session.reused
        ? `Joining open session ${bold(session.label)}`
        : "Sentry Local telemetry session",
    );
    // Beyond loopback, such as in a container, only the listener is reachable.
    const viewerUrl = isLoopbackHost(flags.host)
      ? session.streamUrl
      : `${address}/stream`;
    printLocalViewerHint(viewerUrl, useJson);
    logger.info(`  Session: ${bold(session.id)} (${session.label})`);
    // The daemon's own address outlives this session, so it can stay in an
    // app's config.
    logger.info(
      `  Ingest: ${bold(`${address}/stream`)}${session.ownBuffer || session.listenUrl ? "" : " (goes to the newest open session)"}`,
    );
    logger.info(
      otlpUrl
        ? `  OTLP:   ${bold(otlpUrl)} (HTTP)`
        : `  OTLP:   ${bold(`${address}/stream`)} (HTTP; port ${OTLP_HTTP_PORT} is not available)`,
    );
    logger.info(
      `  Set ${bold("SENTRY_SPOTLIGHT")}=${address}/stream in your app`,
    );
    logger.info("Press Ctrl-C to stop.");
    await openLocalUiIfRequested(flags.open, viewerUrl);

    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      yield* records.until(
        consumeSSE({
          activeFilters,
          quiet: flags.quiet,
          showAttributes: flags.attributes,
          signal: controller.signal,
          streamUrl: leasedStreamUrl(session),
          useJson,
          onRecord: records.push,
        }),
      );
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      controller.abort();
      await session.release();
    }
  },
});
