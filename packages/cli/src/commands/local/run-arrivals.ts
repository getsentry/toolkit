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

/** The first line a person sees, so an empty run starts on a lighter note. */
const PERSON_OPENER =
  "Nothing to catch this time; maybe your app forgot to throw.";

/**
 * Why a run captured nothing, what to do about it, and the docs link. A
 * person gets a light first line. A coding agent instead gets numbered
 * steps to debug the setup until events arrive: it acts on steps and
 * commands more readily than on prose, and they would crowd a terminal.
 */
export function nothingArrivedNotice(context: NothingArrivedContext): string {
  const docs = `Docs: ${LOCAL_DOCS_URL}`;
  if (!context.agent) {
    return [
      PERSON_OPENER,
      nothingArrivedReason(
        context,
        "We didn't receive any events from this run.",
      ),
      docs,
    ].join("\n");
  }
  const reason = nothingArrivedReason(
    context,
    "Nothing reached Sentry Local from this run.",
  );
  const steps = agentSteps(context).map((step, i) => `${i + 1}. ${step}`);
  return [
    reason,
    "To debug it and start receiving events:",
    ...steps,
    docs,
  ].join("\n");
}

/** What an agent does to get events into Sentry Local, in order. */
function agentSteps(context: NothingArrivedContext): string[] {
  const steps = [setupStep(context)];
  steps.push(
    context.worker
      ? "Send the Worker a request, such as curl against the URL wrangler prints."
      : "Make the app send something: load a page, call an endpoint, or throw a test error.",
  );
  if (context.session === undefined) {
    // With --session, --verify waits for a trace across two services instead.
    steps.push(
      "Run it again with --verify, which waits for the app's first event and fails if none comes.",
    );
  } else {
    const label = commandArg(context.session);
    steps.push(
      `Check what arrived: ${sentry`local event list ${label} --json`}`,
    );
  }
  steps.push(`For each SDK's setup, read ${sentry`help local run`}.`);
  return steps;
}

/** The first step: make the SDK send to Sentry Local at all. */
function setupStep(context: NothingArrivedContext): string {
  const { housekeeping, needsDsn, worker, userDsn } = context;
  if (housekeeping.size > 0) {
    return "The SDK reaches Sentry Local, so make it capture something: an error, or turn on tracing (tracesSampleRate) or logs (enableLogs).";
  }
  if (worker) {
    return "Set tunnel: env.SENTRY_SPOTLIGHT and a DSN in the Worker's Sentry config.";
  }
  if (userDsn && needsDsn) {
    // The first line only says where the set DSN sends, so name the Local one.
    return `Point SENTRY_DSN at Sentry Local instead: ${localDsnAdvice(context)}`;
  }
  if (needsDsn) {
    return "Give the app the Sentry Local DSN as above; its SDK ignores SENTRY_SPOTLIGHT.";
  }
  return "Check that the app calls Sentry.init when it starts, with Spotlight on; it reads SENTRY_SPOTLIGHT, which this run sets.";
}

/** The first line of {@link nothingArrivedNotice}. */
function nothingArrivedReason(
  {
    housekeeping,
    needsDsn,
    worker,
    userDsn,
    session,
    url,
    pinPort,
    workerHint,
  }: NothingArrivedContext,
  lead: string,
): string {
  if (housekeeping.size > 0) {
    return `The SDK connected but sent only ${[...housekeeping].join(", ")}: no errors, traces, or logs reached Sentry Local.`;
  }
  if (worker) {
    return `${lead} ${workerHint}`;
  }
  if (!needsDsn) {
    return `${lead} Check that the app starts the Sentry SDK; a server sends nothing until it handles a request.`;
  }
  if (userDsn) {
    return `${lead} SENTRY_DSN is set, so SDKs that ignore SENTRY_SPOTLIGHT, such as Go and Rust, send where it points instead.`;
  }
  const needsDsnHint =
    "Some SDKs, such as those for Go and Rust, ignore SENTRY_SPOTLIGHT and need SENTRY_DSN.";
  return `${lead} ${needsDsnHint} ${localDsnAdvice({ session, url, pinPort })}`;
}

/** How a DSN-only app gets a DSN that sends to Sentry Local. */
function localDsnAdvice({
  session,
  url,
  pinPort,
}: Pick<NothingArrivedContext, "session" | "url" | "pinPort">): string {
  if (session !== undefined) {
    // A session's DSN names its ID, so it changes when the run's session
    // closes; a session the user created stays open across runs.
    const label = commandArg(session);
    return `Create the session with ${sentry`local session create ${label}`}, then start the app with its dsn as SENTRY_DSN under ${sentry`local run --session ${label}`}.`;
  }
  // Without --port, the next run may listen on another port.
  const dsn = new URL(url);
  dsn.port = String(pinPort);
  return `Set SENTRY_DSN=${localDsn(dsn.href)} and run with --port ${pinPort}, or use --session, which hands go and cargo a DSN.`;
}

/** Runtimes and package managers whose SDKs read SENTRY_SPOTLIGHT. */
const SPOTLIGHT_RUNTIME_RE =
  /^(?:node|nodejs|bun|deno|python[\d.]*|php|npm|npx|pnpm|yarn|uv|poetry)$/;

/** Script files a runtime with Spotlight support, such as Node.js, runs. */
const SCRIPT_RE = /\.(?:[cm]?[jt]sx?|py|php|sh)$/i;

/** Go, Rust, and Elixir tools, whose SDKs read only SENTRY_DSN. */
export const DSN_ONLY_PROGRAMS = new Set([
  "go",
  "cargo",
  "mix",
  "iex",
  "elixir",
]);

/**
 * Whether a program likely reads only SENTRY_DSN: a Go, Rust, or Elixir tool,
 * or a binary started by its path, such as `./target/debug/api`. Ruby reads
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
