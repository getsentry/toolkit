/**
 * Record the wrapped app's stdout and stderr as Sentry log items.
 *
 * `sentry local run` passes the app's output through to the terminal
 * unchanged and also sends each line, as a log, to the receiver the app sends
 * to. The viewer and the JSON tail then show the app's output next to its
 * telemetry. Lines are batched into one log envelope per flush, so a chatty
 * app uses up the receiver's envelope retention slowly, and the queue is
 * bounded, so an app that writes faster than the receiver takes loses lines
 * instead of growing memory.
 */

import type { ChildProcess } from "node:child_process";
import { type Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { CLI_VERSION } from "../../lib/constants.js";
import { SENTRY_CONTENT_TYPE } from "../../lib/formatters/local.js";
import { stripAnsi } from "../../lib/formatters/strip-ansi.js";
import { logger } from "../../lib/logger.js";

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

/** Most lines in one envelope. 200 full lines stay well under the body limit. */
export const MAX_BATCH_LINES = 200;

/** Most lines waiting to be sent; the oldest are dropped to make room. */
export const MAX_PENDING_LINES = 2000;

/** How long a line waits for others before its envelope is sent. */
export const FLUSH_INTERVAL_MS = 1000;

/** How long one envelope POST may take. */
const SEND_TIMEOUT_MS = 5000;

/** How long `close()` waits to send what is left. */
const CLOSE_TIMEOUT_MS = 3000;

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
};

/** Whether this process runs inside a `local run` that captures output. */
export function insideOutputCapture(): boolean {
  return process.env[CAPTURING_OUTPUT_ENV] === "1";
}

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
 * Whether a tail prints an envelope. A human tail never prints captured
 * output, since the app's terminal already shows it, and no tail prints it
 * inside a capturing run, where its lines would be captured again.
 */
export function tailShowsEnvelope(
  header: Record<string, unknown>,
  useJson: boolean,
): boolean {
  return !isCapturedOutput(header) || (useJson && !insideOutputCapture());
}

/** {@link tailShowsEnvelope} for a buffered envelope; one that didn't parse shows. */
export function tailShowsContainer(
  container: {
    getParsedEnvelope: () => {
      envelope: [Record<string, unknown>, unknown];
    } | null;
  },
  useJson: boolean,
): boolean {
  const header = container.getParsedEnvelope()?.envelope[0];
  return header === undefined || tailShowsEnvelope(header, useJson);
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
  const header = {
    sdk: { name: CAPTURED_OUTPUT_SDK_NAME, version: CLI_VERSION },
  };
  const itemHeader = {
    type: "log",
    item_count: items.length,
    content_type: "application/vnd.sentry.items.log+json",
  };
  return `${JSON.stringify(header)}\n${JSON.stringify(itemHeader)}\n${JSON.stringify({ items })}\n`;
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
   * Pass the child's stdout and stderr through to `destinations` and record
   * each line. The child must have been spawned with piped stdout and stderr.
   * A restarted process attaches its new child to the same capture.
   */
  attach: (
    child: ChildProcess,
    destinations: { stdout: Writable; stderr: Writable },
  ) => void;
  /** Record one raw line; `attach` calls it for every line. */
  record: (stream: OutputStream, raw: string) => void;
  /** Send what is left, waiting at most a few seconds. */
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
  const splitters: { end: () => void }[] = [];
  let pid: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let dropped = 0;
  let sendFailed = false;

  const schedule = () => {
    if (timer === undefined && inFlight === undefined && pending.length > 0) {
      timer = setTimeout(flush, FLUSH_INTERVAL_MS);
      timer.unref();
    }
  };

  // One request at a time; lines that arrive meanwhile wait in `pending`.
  function flush(): void {
    clearTimeout(timer);
    timer = undefined;
    if (inFlight !== undefined || pending.length === 0) {
      return;
    }
    const batch = pending.splice(0, MAX_BATCH_LINES);
    inFlight = send(buildOutputEnvelope(batch, { commandLine, name, pid }))
      .catch((error: unknown) => {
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
  }

  const record = (stream: OutputStream, raw: string) => {
    const body = cleanLine(raw);
    if (!body.trim()) {
      return;
    }
    if (pending.length >= MAX_PENDING_LINES) {
      // Keep the newest lines: the last ones before a crash matter most.
      if (dropped === 0) {
        logger.warn(
          "The app writes output faster than Sentry Local can record it, so some lines are missing from its logs.",
        );
      }
      dropped += pending.splice(0, MAX_BATCH_LINES).length;
    }
    pending.push({ stream, body, timestamp: now() / 1000 });
    // Only the timer flushes, so a chatty app adds at most one envelope a
    // second and can't push the SDK's events out of retention quickly.
    schedule();
  };

  const capture = (
    stream: OutputStream,
    source: Readable | null,
    destination: Writable,
  ) => {
    if (!source) {
      return;
    }
    // `pipe` handles backpressure; pausing the source also pauses `data`.
    source.pipe(destination, { end: false });
    const splitter = createLineSplitter((line) => record(stream, line));
    splitters.push(splitter);
    source.on("data", (chunk: Buffer) => splitter.push(chunk));
    source.once("end", () => splitter.end());
  };

  return {
    attach(child, destinations) {
      pid = child.pid;
      capture("stdout", child.stdout, destinations.stdout);
      capture("stderr", child.stderr, destinations.stderr);
    },
    record,
    async close() {
      // `end` already fired for streams that closed; ending twice is a no-op.
      for (const splitter of splitters) {
        splitter.end();
      }
      const drain = async () => {
        while (pending.length > 0 || inFlight !== undefined) {
          flush();
          // oxlint-disable-next-line no-await-in-loop -- sequential by design (one request at a time)
          await inFlight;
        }
      };
      let deadline: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        drain(),
        new Promise<void>((done) => {
          deadline = setTimeout(done, CLOSE_TIMEOUT_MS);
          deadline.unref();
        }),
      ]);
      clearTimeout(deadline);
      clearTimeout(timer);
      if (dropped > 0) {
        logger.debug(`Dropped ${dropped} lines of app output`);
      }
    },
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
