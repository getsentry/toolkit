/**
 * What the apps of a `local run` sent, so a run that captured nothing can
 * say why instead of ending in silence.
 */

import { win32 } from "node:path";
import { sentry } from "../../lib/app-identity.js";
import { shellQuote } from "../../lib/utils.js";
import { isTelemetryItemType, sanitize } from "../../lib/formatters/local.js";
import { text } from "./event-summary.js";
import { isCapturedOutput } from "./output-capture.js";
import type { TraceLinkEnvelope } from "./trace-links.js";
import { envelopeReceivedAt } from "./viewer-protocol.js";

export type ArrivalTracker = {
  add(envelope: TraceLinkEnvelope): void;
  /** Whether an error, trace, log, or other telemetry arrived. */
  readonly telemetry: boolean;
  /** Item types of the housekeeping that arrived, such as `session`. */
  readonly housekeeping: ReadonlySet<string>;
};

/**
 * Track what arrives from the apps. Envelopes the receiver took before
 * `since` (epoch milliseconds) are skipped, as a receiver or session the run
 * attaches to replays what it already holds, and so is the run's own
 * captured output, which arrives whatever the SDK does.
 */
/** Housekeeping item types a notice names at most. */
const MAX_HOUSEKEEPING_TYPES = 5;

export function createArrivalTracker(since: number): ArrivalTracker {
  let telemetry = false;
  const housekeeping = new Set<string>();
  return {
    add([header, items]) {
      const id = text(header["__spotlight_envelope_id"]);
      const at = id ? envelopeReceivedAt(id) : undefined;
      if ((at !== undefined && at < since) || isCapturedOutput(header)) {
        return;
      }
      for (const [{ type }] of items) {
        const itemType = text(type);
        if (isTelemetryItemType(itemType)) {
          telemetry = true;
        } else if (itemType && housekeeping.size < MAX_HOUSEKEEPING_TYPES) {
          // Item types are untrusted input that ends up in the terminal.
          const safeType = sanitize(itemType).trim();
          if (safeType) {
            housekeeping.add(safeType);
          }
        }
      }
    },
    get telemetry() {
      return telemetry;
    },
    housekeeping,
  };
}

/** How a run that captured nothing reached its apps. */
export type NothingArrivedContext = {
  housekeeping: ReadonlySet<string>;
  /**
   * Whether an app likely reads only SENTRY_DSN, such as a Go or Rust
   * program, and the run didn't hand it one.
   */
  needsDsn: boolean;
  /** Whether the app is a Worker that `wrangler dev` runs. */
  worker: boolean;
  /** Whether the user set SENTRY_DSN for the run. */
  userDsn: boolean;
  /** The run's session label; the run has no session when undefined. */
  session: string | undefined;
  /** The Local server a run without a session listens on. */
  url: string;
  /** The port a run without a session should pin to keep its DSN. */
  pinPort: number;
  /** Text for a Worker, which the verify path also shows. */
  workerHint: string;
  /** Whether a coding agent runs the CLI; it gets commands to run next. */
  agent: boolean;
};

/** Sentry Local docs, which the notice links for everyone. */
const LOCAL_DOCS_URL = "https://cli.sentry.dev/commands/local/";

/** A word for a command hint: quoted unless it is a plain word. */
function commandArg(value: string): string {
  return /^[\w.:-]+$/.test(value) ? value : shellQuote(sanitize(value));
}

/**
 * Why a run captured nothing and what to do about it, then the docs link.
 * A coding agent also gets commands it can run next: it acts on those more
 * readily than on prose, and the extra lines would only crowd a terminal.
 */
export function nothingArrivedNotice(context: NothingArrivedContext): string {
  const lines = [nothingArrivedReason(context)];
  if (context.agent) {
    lines.push(`How each SDK finds Sentry Local: ${sentry`help local run`}`);
    if (context.session !== undefined) {
      const label = commandArg(context.session);
      lines.push(
        `What the session holds: ${sentry`local event list ${label} --json`}`,
      );
    }
  }
  lines.push(`Docs: ${LOCAL_DOCS_URL}`);
  return lines.join("\n");
}

/** The first line of {@link nothingArrivedNotice}. */
function nothingArrivedReason({
  housekeeping,
  needsDsn,
  worker,
  userDsn,
  session,
  url,
  pinPort,
  workerHint,
}: NothingArrivedContext): string {
  if (housekeeping.size > 0) {
    return `The SDK connected but sent only ${[...housekeeping].join(", ")}: no errors, traces, or logs reached Sentry Local.`;
  }
  const lead = "Nothing reached Sentry Local from this run.";
  if (worker) {
    return `${lead} ${workerHint}`;
  }
  if (!needsDsn) {
    return `${lead} Check that the app starts the Sentry SDK; a server sends nothing until it handles a request.`;
  }
  if (userDsn) {
    return `${lead} SENTRY_DSN is set, so SDKs without Spotlight support, such as Go and Rust, send where it points instead.`;
  }
  const noSpotlight =
    "SDKs without Spotlight support, such as a compiled Go or Rust binary, ignore SENTRY_SPOTLIGHT and need SENTRY_DSN.";
  if (session !== undefined) {
    // A session's DSN names its ID, so it changes when the run's session
    // closes; a session the user created stays open across runs.
    const label = commandArg(session);
    return `${lead} ${noSpotlight} Create the session with ${sentry`local session create ${label}`}, then start the app with its dsn as SENTRY_DSN under ${sentry`local run --session ${label}`}.`;
  }
  // Without --port, the next run may listen on another port.
  const dsn = new URL(url);
  dsn.port = String(pinPort);
  return `${lead} ${noSpotlight} Set SENTRY_DSN=${localDsn(dsn.href)} and run with --port ${pinPort}, or use --session, which hands go and cargo a DSN.`;
}

/** Runtimes and package managers whose SDKs read SENTRY_SPOTLIGHT. */
const SPOTLIGHT_RUNTIME_RE =
  /^(?:node|nodejs|bun|deno|python[\d.]*|php|npm|npx|pnpm|yarn|uv|poetry)$/;

/** Script files a runtime with Spotlight support, such as Node.js, runs. */
const SCRIPT_RE = /\.(?:[cm]?[jt]sx?|py|php|sh)$/i;

/** Programs whose SDKs read only SENTRY_DSN: Go and Rust. */
const DSN_ONLY_PROGRAMS = new Set(["go", "cargo"]);

/**
 * Whether a program likely reads only SENTRY_DSN: `go` or `cargo`, or a
 * binary started by its path, such as `./target/debug/api`. Ruby reads
 * SENTRY_SPOTLIGHT on its own, so a Rails app doesn't count.
 */
export function likelyDsnOnly(argv: readonly string[]): boolean {
  const command = argv[0] ?? "";
  const program = win32
    .basename(command)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, "");
  return (
    DSN_ONLY_PROGRAMS.has(program) ||
    (/[\\/]/.test(command) &&
      !SCRIPT_RE.test(command) &&
      !SPOTLIGHT_RUNTIME_RE.test(program))
  );
}

/** A DSN that sends to the Local server at `url`, for SDKs that take only a DSN. */
export function localDsn(url: string): string {
  const dsn = new URL(url);
  dsn.username = "key";
  dsn.pathname = "/0";
  return dsn.href;
}
