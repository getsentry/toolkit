/**
 * What the apps of a `local run` sent, so a run that captured nothing can
 * say why instead of ending in silence.
 */

import { sentry } from "../../lib/app-identity.js";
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
        } else if (itemType) {
          // Item types are untrusted input that ends up in the terminal.
          housekeeping.add(sanitize(itemType).trim());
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
  /** Whether the run handed an app the session DSN. */
  gaveDsn: boolean;
  /** Whether the user set SENTRY_DSN for the run. */
  userDsn: boolean;
  /** The run's session label; the run has no session when undefined. */
  session: string | undefined;
  /** The Local server a run without a session listens on. */
  url: string;
};

/** Why a run captured nothing, and what to do about it. */
export function nothingArrivedNotice({
  housekeeping,
  gaveDsn,
  userDsn,
  session,
  url,
}: NothingArrivedContext): string {
  if (housekeeping.size > 0) {
    return `The SDK connected but sent only ${[...housekeeping].join(", ")}: no errors, traces, or logs reached Sentry Local.`;
  }
  const lead = "Nothing reached Sentry Local from this run.";
  if (gaveDsn) {
    return `${lead} Check that the app starts the Sentry SDK.`;
  }
  if (userDsn) {
    return `${lead} SENTRY_DSN is set, so SDKs without Spotlight support, such as Go and Rust, send where it points instead.`;
  }
  const noSpotlight =
    "SDKs without Spotlight support, such as a compiled Go or Rust binary, ignore SENTRY_SPOTLIGHT and need SENTRY_DSN.";
  if (session !== undefined) {
    // A session's DSN names its ID, so it changes when the run's session
    // closes; a session the user created stays open across runs.
    return `${lead} ${noSpotlight} Create the session with ${sentry`local session create ${session}`}, then start the app with its dsn as SENTRY_DSN under ${sentry`local run --session ${session}`}.`;
  }
  // Without --port, the next run may listen on another port.
  return `${lead} ${noSpotlight} Set SENTRY_DSN=${localDsn(url)} and run with --port ${new URL(url).port}, or use --session, which hands go and cargo a DSN.`;
}

/** A DSN that sends to the Local server at `url`, for SDKs that take only a DSN. */
export function localDsn(url: string): string {
  const dsn = new URL(url);
  dsn.username = "key";
  dsn.pathname = "/0";
  return dsn.href;
}
