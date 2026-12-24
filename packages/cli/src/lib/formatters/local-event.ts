/**
 * Human output for `local event view`. An error or message reads like the
 * hosted `event view`: its details, request, full stack trace, breadcrumbs,
 * and tags. Any other envelope, such as a transaction or a log batch, shows
 * its summary and then each item the way the tail prints it, so a log batch
 * lists every log. `--json` prints the control plane's answer as is.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import { record, text } from "../../commands/local/event-summary.js";
import {
  codeSafe,
  hostedEvent,
  messageText,
} from "../../commands/local/hosted-event.js";
import { logger } from "../logger.js";
import { formatEventDetails, plainSafeMuted } from "./human.js";
import { ERROR_TYPES, formatItem, sanitize } from "./local.js";
import { mdKvTable, renderMarkdown } from "./markdown.js";
import { formatLocalDateTime } from "./time-utils.js";

/** `local event view` data: the event's summary and its decoded envelope. */
type LocalEventView = {
  readonly eventId: string;
  readonly type?: string;
  readonly level?: string;
  readonly title?: string;
  /** When the SDK recorded it, ISO 8601. */
  readonly timestamp?: string;
  readonly traceId?: string;
  /** When the receiver accepted the envelope, ISO 8601. */
  readonly receivedAt?: string;
  /** Logs in a log batch, or the spans of a span batch the tail counts. */
  readonly count?: number;
  readonly envelope?: unknown;
};

/** Nesting below which {@link clean} leaves a payload as it is. */
const MAX_CLEAN_DEPTH = 32;

/**
 * The payload with every string, keys included, run through
 * {@link sanitize}, so an SDK's data can't send escape sequences to the
 * terminal or break lines.
 */
function clean(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return sanitize(value);
  }
  if (value === null || typeof value !== "object" || depth >= MAX_CLEAN_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => clean(item, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      sanitize(key),
      clean(item, depth + 1),
    ]),
  );
}

/** Summary table for an envelope that is not an error or message. */
function formatSummary(view: LocalEventView): string {
  const rows: [string, string][] = [];
  const cell = (value: string) => tableCell(sanitize(value));
  if (view.type) {
    rows.push([
      "Type",
      view.count ? `${cell(view.type)} (${view.count})` : cell(view.type),
    ]);
  }
  if (view.level) rows.push(["Level", cell(view.level)]);
  if (view.title) rows.push(["Title", cell(view.title)]);
  if (view.traceId) rows.push(["Trace", `\`${codeSafe(view.traceId)}\``]);
  if (view.timestamp) {
    rows.push(["Time", formatLocalDateTime(view.timestamp)]);
  }
  if (view.receivedAt) {
    rows.push(["Received", formatLocalDateTime(view.receivedAt)]);
  }
  return renderMarkdown(
    `## Event \`${codeSafe(view.eventId)}\`\n\n${rows.length > 0 ? `${mdKvTable(rows)}\n` : ""}`,
  );
}

/** Item types the tail draws from their own data; the rest get a label. */
const DRAWN_ITEM_TYPES = new Set([
  ...ERROR_TYPES,
  "transaction",
  "span",
  "log",
  "replay_event",
  "replay_recording",
]);

/**
 * An item the way the tail prints it. Others, such as an attachment, have
 * no time of their own, and the tail would show the current time, so they
 * get only their type, as does an item whose data the tail can't read.
 */
function itemLines(
  type: string | undefined,
  payload: Record<string, unknown>,
  header: Record<string, unknown>,
): string[] {
  const label = `${plainSafeMuted("•")} ${sanitize(type ?? "unknown")}`;
  if (!(type && DRAWN_ITEM_TYPES.has(type))) {
    return [label];
  }
  try {
    return formatItem(type, payload, header, type);
  } catch (error) {
    logger.debug(`Could not draw a ${type} item`, error);
    return [label];
  }
}

/** The error or message event, like the hosted `event view`. */
function formatEvent(
  rawPayload: Record<string, unknown>,
  view: LocalEventView,
): string {
  const message = messageText(rawPayload)
    ?.split(/\r?\n/)
    .map(sanitize)
    .join("\n");
  const payload = record(clean(rawPayload));
  const heading = sanitize(message?.split("\n")[0] || view.title || "Event");
  const details = formatEventDetails(
    hostedEvent(payload, view, message),
    heading,
  );
  // A long or multi-line message doesn't fit the heading.
  if (!message || message === heading) {
    return details;
  }
  const longestTicks = Math.max(
    0,
    ...(message.match(/`+/g) ?? []).map((ticks) => ticks.length),
  );
  const fence = "`".repeat(Math.max(3, longestTicks + 1));
  return `${details}\n${renderMarkdown(`### Message\n\n${fence}\n${message}\n${fence}\n`)}`;
}

/** Format `local event view` output. */
export function formatLocalEventView(data: Record<string, unknown>): string {
  const view = data as LocalEventView;
  const [rawHeader, rawItems] = Array.isArray(view.envelope)
    ? view.envelope
    : [];
  const header = record(rawHeader);
  const items = (Array.isArray(rawItems) ? rawItems : []).flatMap((item) =>
    Array.isArray(item)
      ? [{ type: text(record(item[0])["type"]), payload: record(item[1]) }]
      : [],
  );
  const event = items.find(({ type }) => type === "event");
  let first: string | undefined;
  if (event) {
    try {
      first = formatEvent(event.payload, view);
    } catch (error) {
      // Data no SDK should send; the summary and `--json` still show it.
      logger.debug("Could not draw the event like the hosted view", error);
    }
  }
  const sections = [first ?? formatSummary(view)];
  // The event above already shows its own item.
  const lines = items
    .filter((item) => item !== event)
    .flatMap(({ type, payload }) => itemLines(type, payload, header));
  if (lines.length > 0) {
    sections.push("", plainSafeMuted("─── Items ───"), "", ...lines);
  }
  return sections.join("\n");
}
