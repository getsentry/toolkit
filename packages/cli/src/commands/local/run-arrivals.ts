/**
 * What the apps of a `local run` sent, so a run that captured nothing can
 * say why instead of ending in silence.
 */

import { sentry } from "../../lib/app-identity.js";
import { shellQuote } from "../../lib/utils.js";
import { isTelemetryItemType, sanitize } from "../../lib/formatters/local.js";
import { text } from "./payload-values.js";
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
  /** Whether the app is a Worker that `wrangler dev` runs. */
  worker: boolean;
  /** The variable that kept the run from setting SENTRY_DSN, if any. */
  dsnBlockedBy: string | undefined;
  /** Where the run's containers send on Linux, which a firewall can block. */
  bridgeAddress?: string | undefined;
  /** The run's session label; the run has no session when undefined. */
  session: string | undefined;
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
      `Check what arrived: ${sentry`local envelope list ${label} --json`}`,
    );
  }
  steps.push(`For each SDK's setup, read ${sentry`help local run`}.`);
  return steps;
}

/** The first step: make the SDK send to Sentry Local at all. */
function setupStep(context: NothingArrivedContext): string {
  const { housekeeping, worker, dsnBlockedBy } = context;
  if (housekeeping.size > 0) {
    return "The SDK reaches Sentry Local, so make it capture something: an error, or turn on tracing (tracesSampleRate) or logs (enableLogs).";
  }
  if (worker) {
    return "Set tunnel: env.SENTRY_SPOTLIGHT and a DSN in the Worker's Sentry config.";
  }
  if (dsnBlockedBy) {
    return `If the app's SDK ignores SENTRY_SPOTLIGHT, as those for Go and Rust do, unset ${dsnBlockedBy} for this run.`;
  }
  return "Check that the app calls Sentry.init when it starts, and sets no DSN in code; it reads SENTRY_SPOTLIGHT or SENTRY_DSN, which this run sets.";
}

/** The first line of {@link nothingArrivedNotice}. */
function nothingArrivedReason(
  {
    housekeeping,
    worker,
    dsnBlockedBy,
    bridgeAddress,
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
  const firewall = bridgeAddress
    ? ` The containers send to ${bridgeAddress}, which a firewall such as ufw can block.`
    : "";
  return `${lead} Check that the app starts the Sentry SDK; a server sends nothing until it handles a request.${firewall} ${dsnHint(dsnBlockedBy)}`;
}

/** Why an SDK that reads only a DSN, such as Go's, may not reach Local. */
export function dsnHint(dsnBlockedBy: string | undefined): string {
  return dsnBlockedBy
    ? `${dsnBlockedBy} is set, so this run doesn't point SENTRY_DSN at Sentry Local. SDKs that ignore SENTRY_SPOTLIGHT, such as Go and Rust, don't send here.`
    : "SDKs that ignore SENTRY_SPOTLIGHT, such as Go and Rust, send here only when the code sets no DSN.";
}

/**
 * The DSN that sends to `url`, an app's own `/stream` URL. Receivers of every
 * version drop spans of the SDK's own sends to a path under `/stream`.
 */
export function localDsn(url: string): string {
  const dsn = new URL(url);
  dsn.username = "key";
  dsn.pathname += "/0";
  return dsn.href;
}
