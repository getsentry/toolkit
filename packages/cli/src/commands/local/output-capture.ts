/**
 * Record the wrapped app's stdout and stderr as Sentry log items.
 *
 * `sentry local run` passes the app's output through to the terminal
 * unchanged, except with `--json`, and sends each line, as a log, to the
 * receiver the app sends to. The viewer and the JSON tail then show the app's
 * output next to its telemetry. Lines go in batches of up to
 * {@link MAX_BATCH_LINES}, one request at a time: a full batch goes as soon
 * as the previous request is done, and a partial one after
 * {@link FLUSH_INTERVAL_MS}. No line is dropped: when
 * {@link MAX_PENDING_LINES} are waiting, the app's stdout and stderr pipes
 * are paused until half of them are sent, so a chatty app waits on its
 * writes instead of growing memory.
 *
 * Capture stops once a log the app sent itself repeats
 * one of the lines it wrote: the app already logs to Sentry, and capturing
 * would show each of those lines twice. Only a log known to come from that
 * app counts; see {@link OutputCapture.observe}.
 */

import type { ChildProcess } from "node:child_process";
import { type Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { CLI_VERSION } from "../../lib/constants.js";
import {
  blue,
  cyan,
  green,
  magenta,
  yellow,
} from "../../lib/formatters/colors.js";
import { sanitize, SENTRY_CONTENT_TYPE } from "../../lib/formatters/local.js";
import { stripAnsi } from "../../lib/formatters/strip-ansi.js";
import { logger } from "../../lib/logger.js";
import { crashEvent, hasCrashError } from "./crash-error.js";
import type { TraceLinkEnvelope } from "./trace-links.js";

/** SDK name in the header of every envelope of captured output. */
export const CAPTURED_OUTPUT_SDK_NAME = "sentry.cli.local.output";

/**
 * Set for the app that `local run` captures. A `sentry local` command started
 * by that app leaves the output alone: the outer run already records it, and a
 * tail that printed captured output would capture its own lines again.
 */
export const CAPTURING_OUTPUT_ENV = "SENTRY_LOCAL_CAPTURING_OUTPUT";

/** Longest line body, in UTF-16 code units; longer lines are split. */
const MAX_LINE_LENGTH = 8192;

/**
 * Most lines in one envelope. 1,000 typical log lines make an envelope of
 * a few hundred KB, so a chatty app sends few envelopes, and half of
 * {@link MAX_PENDING_LINES} lets one batch be sent while the next fills.
 */
export const MAX_BATCH_LINES = 1000;

/**
 * Most bytes of lines in one envelope, counted with their attributes. Long
 * lines end a batch early; this stays far below the receiver's 10 MiB body
 * limit, even with JSON escapes.
 */
export const MAX_BATCH_BYTES = 1024 * 1024;

/** JSON of a log item besides its body and command line, in bytes, rounded up. */
const ITEM_OVERHEAD_BYTES = 256;

/** Lines waiting to be sent at which the app's output pipes are paused. */
export const MAX_PENDING_LINES = 2000;

/** Lines waiting to be sent at which paused output pipes resume. */
const RESUME_PENDING_LINES = MAX_PENDING_LINES / 2;

/** How long a partial batch waits for more lines before it is sent. */
export const FLUSH_INTERVAL_MS = 1000;

/**
 * How many of the app's latest lines a log it sent itself is compared with.
 * SDKs send logs in batches every few seconds, so this covers a few seconds
 * of a chatty app.
 */
export const MAX_RECENT_LINES = 10_000;

/**
 * Shortest log body compared with the app's lines. A shorter one, like "ok",
 * is found in too many lines to say that the app logs its output to Sentry.
 */
const MIN_REPEATED_LOG_LENGTH = 8;

/** How many of a process's last lines go into the error for its crash. */
export const MAX_CRASH_LINES = 50;

/**
 * How long before a crash an SDK can have sent its error for it. SDKs wait
 * about 2 seconds for it to go out. An older one is another problem, such as
 * a failed request.
 */
const CRASH_ERROR_WINDOW_MS = 5000;

/** How long the last envelopes may take to arrive after an app or run ends. */
export const SETTLE_MS = 300;

/** How long one envelope POST may take. */
const SEND_TIMEOUT_MS = 5000;

type OutputStream = "stdout" | "stderr";

/** OpenTelemetry severity numbers for the levels captured output uses. */
const LEVEL_BY_STREAM = {
  stdout: { level: "info", severity: 9 },
  stderr: { level: "error", severity: 17 },
} as const satisfies Record<OutputStream, { level: string; severity: number }>;

/** One line of output, ready to go into a log item. */
type CapturedLine = {
  stream: OutputStream;
  body: string;
  timestamp: number;
  /** Bytes the line takes in an envelope, about; see {@link MAX_BATCH_BYTES} */
  bytes: number;
};

/**
 * The text of a log body or an output line that matching compares: no ANSI
 * escapes or other control characters, and runs of whitespace as one space,
 * trimmed. A colored line, or a log whose logger pads or wraps it
 * differently, then still matches.
 */
export function normalizeForMatch(text: string): string {
  return (
    stripAnsi(text)
      // oxlint-disable-next-line no-control-regex -- removing control characters requires matching them
      .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * Whether a log the app sent itself, with `body`, repeats `line`, a line it
 * wrote, both {@link normalizeForMatch normalized}: the line contains the
 * body, so a logger's prefix, like `INFO:root:`, doesn't hide the repeat.
 */
export function logRepeatsLine(body: string, line: string): boolean {
  return body.length >= MIN_REPEATED_LOG_LENGTH && line.includes(body);
}

/** The normalized body of each log item in an envelope. */
function* logBodies(envelope: TraceLinkEnvelope): Generator<string> {
  for (const [itemHeader, payload] of envelope[1]) {
    if (itemHeader["type"] !== "log") {
      continue;
    }
    const items = (payload as { items?: unknown } | null)?.items;
    for (const item of Array.isArray(items) ? items : []) {
      const body = (item as { body?: unknown } | null)?.body;
      if (typeof body === "string") {
        yield normalizeForMatch(body);
      }
    }
  }
}

/** Whether this process runs inside a `local run` that captures output. */
export function insideOutputCapture(): boolean {
  return process.env[CAPTURING_OUTPUT_ENV] === "1";
}

const CAPTURED_OUTPUT_HEADER = {
  sdk: { name: CAPTURED_OUTPUT_SDK_NAME, version: CLI_VERSION },
};

/** Whether an envelope header marks an envelope of captured output. */
export function isCapturedOutput(header: Record<string, unknown>): boolean {
  const sdk = header["sdk"];
  return (
    typeof sdk === "object" &&
    sdk !== null &&
    (sdk as { name?: unknown }).name === CAPTURED_OUTPUT_SDK_NAME
  );
}

/**
 * Whether a tail prints an envelope. Captured output needs `showsOutput`: a
 * human tail of `local run` or `local serve` doesn't print it, since the app's
 * terminal already shows it. No tail prints it inside a capturing run, where
 * its lines would be captured again.
 */
export function tailShowsEnvelope(
  header: Record<string, unknown>,
  showsOutput: boolean,
): boolean {
  return !isCapturedOutput(header) || (showsOutput && !insideOutputCapture());
}

/** {@link tailShowsEnvelope} for a buffered envelope; one that didn't parse shows. */
export function tailShowsContainer(
  container: {
    getParsedEnvelope: () => {
      envelope: [Record<string, unknown>, unknown];
    } | null;
  },
  showsOutput: boolean,
): boolean {
  const header = container.getParsedEnvelope()?.envelope[0];
  return header === undefined || tailShowsEnvelope(header, showsOutput);
}

/**
 * The lines of a `log` item that {@link buildOutputEnvelope} made, as the
 * terminal of `local run` showed them, but without the app's colors.
 */
export function capturedLines(
  payload: Record<string, unknown>,
  prefixFor: (process: string) => string,
): string[] {
  const items = (payload["items"] ?? []) as {
    body: string;
    attributes: { "service.name"?: { value: string } };
  }[];
  return items.map(({ body, attributes }) => {
    // Runs of an older CLI don't name their processes.
    const process = attributes["service.name"]?.value;
    return `${process ? prefixFor(process) : ""}${sanitize(body)}`;
  });
}

/**
 * Env vars for an app whose output is captured. Its stdout and stderr become
 * pipes, so Python would buffer `print` output until exit and color libraries
 * would turn color off. `terminal` says whether the app's stdout ends up on a
 * terminal, where color should stay on. Variables the user set are kept.
 */
export function outputCaptureEnv(
  env: Record<string, string | undefined>,
  terminal: boolean,
): Record<string, string> {
  const extra: Record<string, string> = { [CAPTURING_OUTPUT_ENV]: "1" };
  if (env["PYTHONUNBUFFERED"] === undefined) {
    extra["PYTHONUNBUFFERED"] = "1";
  }
  if (terminal && env["FORCE_COLOR"] === undefined && !env["NO_COLOR"]) {
    extra["FORCE_COLOR"] = "1";
  }
  return extra;
}

/**
 * The text a terminal would show for one raw line: what follows the last
 * carriage return (a redrawn progress line shows only its last state), with
 * ANSI escapes and trailing whitespace removed.
 */
export function cleanLine(raw: string): string {
  const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  return stripAnsi(line.slice(line.lastIndexOf("\r") + 1)).trimEnd();
}

/**
 * Split a byte stream into lines, blank ones included. Multi-byte characters
 * split across chunks stay whole, a partial line waits for the rest, and a line longer than
 * `maxLength` is emitted in pieces so one endless line can't grow the buffer.
 */
export function createLineSplitter(
  onLine: (line: string) => void,
  maxLength = MAX_LINE_LENGTH,
): { push: (chunk: Buffer | string) => void; end: () => void } {
  const decoder = new StringDecoder("utf8");
  let partial = "";
  // Emits the pieces of `text` that are `maxLength` long; returns the rest.
  const emitLong = (text: string): string => {
    let rest = text;
    while (rest.length >= maxLength) {
      // Don't cut a surrogate pair in half.
      const code = rest.charCodeAt(maxLength - 1);
      const cut =
        maxLength > 1 && code >= 0xd8_00 && code <= 0xdb_ff
          ? maxLength - 1
          : maxLength;
      onLine(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    return rest;
  };
  const take = (text: string) => {
    partial += text;
    let start = 0;
    let newline = partial.indexOf("\n", start);
    while (newline !== -1) {
      const line = partial.slice(start, newline);
      const rest = emitLong(line);
      // A blank line is a line too; only the empty rest of a long line isn't.
      if (rest || !line) {
        onLine(rest);
      }
      start = newline + 1;
      newline = partial.indexOf("\n", start);
    }
    partial = emitLong(partial.slice(start));
  };
  return {
    push: (chunk) =>
      take(typeof chunk === "string" ? chunk : decoder.write(chunk)),
    end: () => {
      take(decoder.end());
      if (partial) {
        onLine(partial);
        partial = "";
      }
    },
  };
}

/**
 * Serialize captured lines as one envelope with one `log` item. Attributes
 * follow OpenTelemetry names: `log.iostream` for the stream,
 * `process.command_line` and `process.pid` for the app, and `service.name`
 * for the name of the run's process that wrote it.
 */
function buildOutputEnvelope(
  lines: readonly CapturedLine[],
  app: { commandLine: string; name: string; pid?: number | undefined },
): string {
  const items = lines.map(({ stream, body, timestamp }) => {
    const { level, severity } = LEVEL_BY_STREAM[stream];
    const attributes: Record<string, { value: string | number; type: string }> =
      {
        "log.iostream": { value: stream, type: "string" },
        "process.command_line": { value: app.commandLine, type: "string" },
        "service.name": { value: app.name, type: "string" },
      };
    if (app.pid !== undefined) {
      attributes["process.pid"] = { value: app.pid, type: "integer" };
    }
    return { timestamp, level, severity_number: severity, body, attributes };
  });
  const itemHeader = {
    type: "log",
    item_count: items.length,
    content_type: "application/vnd.sentry.items.log+json",
  };
  return `${JSON.stringify(CAPTURED_OUTPUT_HEADER)}\n${JSON.stringify(itemHeader)}\n${JSON.stringify({ items })}\n`;
}

/** POST one envelope to a receiver's ingest URL. */
async function postEnvelope(ingestUrl: string, body: string): Promise<void> {
  const res = await fetch(ingestUrl, {
    method: "POST",
    headers: { "Content-Type": SENTRY_CONTENT_TYPE },
    body,
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  // Drain the body so the connection can be reused.
  await res.arrayBuffer();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
}

type OutputCaptureOptions = {
  /** The receiver URL the app sends its envelopes to. */
  ingestUrl: string;
  /** The command the user ran, for `process.command_line`. */
  commandLine: string;
  /** The run's name for the process, for `service.name`. */
  name: string;
  /** Sends one envelope; POSTs to `ingestUrl` by default. */
  send?: (body: string) => Promise<void>;
  /** Current time in milliseconds; `Date.now` by default. */
  now?: () => number;
};

export type OutputCapture = {
  /**
   * Record each line of the child's stdout and stderr, and pass them through
   * to `destinations` when given. The child must have been spawned with
   * piped stdout and stderr. A restarted process attaches its new child to
   * the same capture.
   */
  attach: (
    child: ChildProcess,
    destinations?: { stdout: Writable; stderr: Writable },
  ) => void;
  /** Record one raw line; `attach` calls it for every line. */
  record: (stream: OutputStream, raw: string) => void;
  /**
   * Look at an envelope that this app is known to have sent. A log in it that
   * repeats one of the app's recent lines stops the capture. Never pass an
   * envelope whose sender is unknown: another app can log the same text.
   */
  observe: (envelope: TraceLinkEnvelope) => void;
  /**
   * Record an error for a process that crashed, with its last lines, unless
   * its SDK sent one. `how` completes "web …", as in "exited with code 1".
   */
  recordCrash: (how: string) => Promise<void>;
  /**
   * Send what is left. Stops early only when a request fails, since the
   * receiver is then gone or stuck.
   */
  close: () => Promise<void>;
};

/** Start capturing output for one run. */
export function createOutputCapture({
  ingestUrl,
  commandLine,
  name,
  send = (body) => postEnvelope(ingestUrl, body),
  now = Date.now,
}: OutputCaptureOptions): OutputCapture {
  const pending: CapturedLine[] = [];
  let pendingBytes = 0;
  const splitters: { end: () => void }[] = [];
  // Write callbacks of the output pipes, held while too many lines wait.
  let held: ((error?: Error | null) => void)[] = [];
  let closing = false;
  let closed = false;
  let pid: number | undefined;
  const commandLineBytes = Buffer.byteLength(commandLine);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let sendFailed = false;
  // The latest lines, normalized, oldest first from `next` on, to compare
  // logs with.
  const recent: string[] = [];
  let next = 0;
  let stopped = false;
  // The process that runs now, for the error if it crashes.
  let current: { lines: string[]; errorAt?: number } = { lines: [] };

  const batchIsFull = () =>
    pending.length >= MAX_BATCH_LINES || pendingBytes >= MAX_BATCH_BYTES;

  /** Lets paused pipes go on once few enough lines wait, or on close. */
  const release = () => {
    if (closing || pending.length <= RESUME_PENDING_LINES) {
      const callbacks = held;
      held = [];
      for (const callback of callbacks) {
        callback();
      }
    }
  };

  /** Sends a full batch now, or a partial one after the flush interval. */
  const schedule = () => {
    if (inFlight !== undefined || pending.length === 0) {
      return;
    }
    if (batchIsFull()) {
      flush();
    } else if (timer === undefined) {
      timer = setTimeout(flush, FLUSH_INTERVAL_MS);
      timer.unref();
    }
  };

  /** The oldest lines that fit in one envelope, taken off `pending`. */
  const takeBatch = (): CapturedLine[] => {
    let count = 0;
    let bytes = 0;
    for (const line of pending) {
      if (count === MAX_BATCH_LINES) {
        break;
      }
      if (count > 0 && bytes + line.bytes > MAX_BATCH_BYTES) {
        break;
      }
      count += 1;
      bytes += line.bytes;
    }
    pendingBytes -= bytes;
    return pending.splice(0, count);
  };

  // One request at a time; lines that arrive meanwhile wait in `pending`.
  function flush(): void {
    clearTimeout(timer);
    timer = undefined;
    if (closed || inFlight !== undefined || pending.length === 0) {
      return;
    }
    const batch = takeBatch();
    inFlight = send(buildOutputEnvelope(batch, { commandLine, name, pid }))
      .catch((error: unknown) => {
        // While closing, the receiver is gone or stuck: send nothing more.
        closed ||= closing;
        // A receiver that went away fails every request; say so once.
        if (!sendFailed) {
          sendFailed = true;
          logger.debug(
            "Could not record the app's output in Sentry Local",
            error,
          );
        }
      })
      .finally(() => {
        inFlight = undefined;
        schedule();
      });
    // Only now: resumed output can fill a batch right away, and its flush
    // must see this request in flight.
    release();
  }

  const record = (stream: OutputStream, raw: string) => {
    const body = cleanLine(raw);
    if (!body.trim()) {
      return;
    }
    // Also after recording stopped: the SDK's logs may not have these.
    current.lines.push(body);
    if (current.lines.length > MAX_CRASH_LINES) {
      current.lines.shift();
    }
    if (stopped) {
      return;
    }
    recent[next] = normalizeForMatch(body);
    next = (next + 1) % MAX_RECENT_LINES;
    const bytes =
      Buffer.byteLength(body) + commandLineBytes + ITEM_OVERHEAD_BYTES;
    pending.push({ stream, body, timestamp: now() / 1000, bytes });
    pendingBytes += bytes;
    schedule();
  };

  const capture = (
    stream: OutputStream,
    source: Readable | null,
    destination: Writable | undefined,
  ) => {
    if (!source) {
      return;
    }
    const splitter = createLineSplitter((line) => record(stream, line));
    splitters.push(splitter);
    // Holding the write callback makes `pipe` pause the source, as a slow
    // terminal does; it resumes once every destination drained.
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        splitter.push(chunk);
        if (closing || pending.length < MAX_PENDING_LINES) {
          done();
        } else {
          held.push(done);
        }
      },
      final(done) {
        splitter.end();
        done();
      },
    });
    source.pipe(sink);
    if (destination) {
      source.pipe(destination, { end: false });
    }
  };

  return {
    attach(child, destinations) {
      pid = child.pid;
      current = { lines: [] };
      capture("stdout", child.stdout, destinations?.stdout);
      capture("stderr", child.stderr, destinations?.stderr);
    },
    record,
    observe(envelope) {
      if (isCapturedOutput(envelope[0])) {
        return;
      }
      if (hasCrashError(envelope)) {
        current.errorAt = now();
      }
      if (stopped) {
        return;
      }
      for (const body of logBodies(envelope)) {
        if (recent.some((line) => logRepeatsLine(body, line))) {
          stopped = true;
          logger.debug(
            "The app sends its output to Sentry as logs, so its output is no longer recorded",
          );
          return;
        }
      }
    },
    async recordCrash(how) {
      const crashed = current;
      const at = now();
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      if ((crashed.errorAt ?? 0) >= at - CRASH_ERROR_WINDOW_MS) {
        return;
      }
      // Its last lines go first.
      flush();
      await inFlight;
      // A command without a name is only numbered.
      const app = /^\d+$/.test(name) ? commandLine : name;
      const event = crashEvent(`${app} ${how}`, crashed.lines, at / 1000);
      try {
        await send(
          `${JSON.stringify(CAPTURED_OUTPUT_HEADER)}\n{"type":"event"}\n${JSON.stringify(event)}\n`,
        );
      } catch (error) {
        logger.debug("Could not record the app's crash in Sentry Local", error);
      }
    },
    async close() {
      // Output still buffered in a paused pipe reaches the splitters now.
      closing = true;
      release();
      // `end` already fired for streams that closed; ending twice is a no-op.
      for (const splitter of splitters) {
        splitter.end();
      }
      while (!closed && (pending.length > 0 || inFlight !== undefined)) {
        flush();
        // oxlint-disable-next-line no-await-in-loop -- sequential by design (one request at a time)
        await inFlight;
      }
      closed = true;
      clearTimeout(timer);
    },
  };
}

/** Colors of the process names before each line, in process order. */
const PREFIX_COLORS = [cyan, magenta, yellow, green, blue];

/**
 * What goes before a line of each process: its name, as foreman shows them.
 * A process that isn't in `names` is added to them. A lone command, which
 * `local run` names "1", gets none until there are several.
 */
export function createProcessPrefixes(
  names: Iterable<string>,
): (name: string) => string {
  const known = [...new Set(names)];
  return (name) => {
    if (!known.includes(name)) known.push(name);
    if (known.length === 1 && name === "1") return "";
    const color = PREFIX_COLORS[known.indexOf(name) % PREFIX_COLORS.length];
    const width = Math.max(...known.map(({ length }) => length));
    return `${(color ?? cyan)(name.padEnd(width))} | `;
  };
}

/**
 * A stream that writes each line to `destination` after `prefix`, as
 * foreman and docker compose show the output of several processes. A line
 * still open when its process restarts continues with the new process's
 * output.
 */
export function prefixLines(destination: Writable, prefix: string): Writable {
  const splitter = createLineSplitter((line) => {
    destination.write(`${prefix}${line}\n`);
  });
  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      splitter.push(chunk);
      done();
    },
    final(done) {
      splitter.end();
      done();
    },
  });
}
