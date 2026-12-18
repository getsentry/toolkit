/**
 * Human output for `local event view`. An error or message reads like the
 * hosted `event view`: its details, request, full stack trace, breadcrumbs,
 * and tags. Any other envelope, such as a transaction or a log batch, shows
 * its summary and then each item the way the tail prints it, so a log batch
 * lists every log. `--json` prints the control plane's answer as is.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import {
  isoTimestamp,
  record,
  text,
} from "../../commands/local/event-summary.js";
import {
  exceptionMessage,
  exceptionValues,
  exceptionValueText,
} from "../../commands/local/exception-values.js";
import type { SentryEvent } from "../../types/index.js";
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

/** A number, or undefined for anything else. */
function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * A string, number, or boolean as text, or undefined for anything else. The
 * hosted formatters expect strings where Relay normalized them; a local SDK
 * can send any JSON there.
 */
function str(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value || undefined;
  }
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : undefined;
}

/** Any value as display text: strings as they are, the rest as JSON. */
function display(value: unknown): string {
  if (value === undefined) {
    return "";
  }
  // Payload values are parsed JSON, so they always serialize back.
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The scalar fields of an object as text, for contexts and the user. */
function scalars(value: unknown): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, field] of Object.entries(record(value))) {
    const fieldText = str(field);
    if (fieldText !== undefined) {
      fields[key] = fieldText;
    }
  }
  return fields;
}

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

/** Text that can't end a markdown code span it is put in. */
function codeSafe(value: string): string {
  return sanitize(value).replaceAll("`", "'");
}

/**
 * An SDK stack frame in the hosted API's shape. The SDK sends snake_case
 * fields and source lines as `pre_context`, `context_line` and
 * `post_context`; the hosted frame has camelCase fields and numbered lines.
 */
function hostedFrame(frame: Record<string, unknown>) {
  const lineNo = num(frame["lineno"]);
  const intLine = Number.isInteger(lineNo) ? lineNo : undefined;
  const pre = Array.isArray(frame["pre_context"]) ? frame["pre_context"] : [];
  const post = Array.isArray(frame["post_context"])
    ? frame["post_context"]
    : [];
  const line = frame["context_line"];
  // Lines can only be numbered when the frame's line comes after its
  // pre_context lines.
  const context: [number, string][] =
    intLine !== undefined && intLine > pre.length && typeof line === "string"
      ? [...pre, line, ...post].map((code, index) => [
          intLine - pre.length + index,
          display(code),
        ])
      : [];
  return {
    filename: str(frame["filename"]),
    absPath: str(frame["abs_path"]),
    module: str(frame["module"]),
    package: str(frame["package"]),
    platform: str(frame["platform"]),
    function: str(frame["function"]) ?? str(frame["symbol"]),
    lineNo: intLine,
    colNo: num(frame["colno"]),
    inApp: frame["in_app"] === true,
    context: context.length > 0 ? context : undefined,
    vars:
      frame["vars"] && typeof frame["vars"] === "object"
        ? Object.fromEntries(
            Object.entries(record(frame["vars"])).map(([key, value]) => [
              key,
              display(value),
            ]),
          )
        : undefined,
    instructionAddr: str(frame["instruction_addr"]),
  };
}

/** The SDK's `values` list of an interface such as `breadcrumbs`, or its array form. */
function interfaceValues(value: unknown): Record<string, unknown>[] {
  return exceptionValues(value).map(record);
}

/** A stack trace's frames in the hosted shape, or undefined without frames. */
function hostedStacktrace(stacktrace: unknown) {
  const frames = record(stacktrace)["frames"];
  return Array.isArray(frames) && frames.length > 0
    ? { frames: frames.map((frame) => hostedFrame(record(frame))) }
    : undefined;
}

/** Text pairs from an object, or from the array-of-pairs form the protocol allows. */
function pairs(value: unknown): [unknown, unknown][] {
  return Array.isArray(value)
    ? value.flatMap((pair) =>
        Array.isArray(pair) ? [[pair[0], pair[1]] as [unknown, unknown]] : [],
      )
    : Object.entries(record(value));
}

/** Request headers as text pairs. */
function headerPairs(headers: unknown): [string, string][] {
  return pairs(headers).flatMap(([key, value]) => {
    const name = str(key);
    const headerValue = str(value);
    return name && headerValue ? [[name, headerValue] as [string, string]] : [];
  });
}

/** Tags as text pairs. */
function tagPairs(tags: unknown): { key: string; value: string }[] {
  return pairs(tags).flatMap(([key, value]) => {
    const name = str(key);
    return name && value !== undefined && value !== null
      ? [{ key: codeSafe(name), value: display(value) }]
      : [];
  });
}

/**
 * The full text of a message event: `logentry.formatted`, else its
 * `message`, else a top-level `message` string or object. Lines are kept,
 * and each is sanitized.
 */
function messageText(payload: Record<string, unknown>): string | undefined {
  const logentry = record(payload["logentry"]);
  const message = payload["message"];
  const raw =
    text(logentry["formatted"]) ??
    text(logentry["message"]) ??
    text(message) ??
    text(record(message)["formatted"]) ??
    text(record(message)["message"]);
  return raw?.split(/\r?\n/).map(sanitize).join("\n");
}

/**
 * An SDK error or message event in the hosted API's shape, so
 * {@link formatEventDetails} draws it like the hosted `event view`.
 */
function hostedEvent(
  payload: Record<string, unknown>,
  view: LocalEventView,
  message: string | undefined,
): SentryEvent {
  const entries: unknown[] = [];
  const request = record(payload["request"]);
  const url = str(request["url"]);
  if (url) {
    entries.push({
      type: "request",
      data: {
        url,
        method: str(request["method"]),
        headers: headerPairs(request["headers"]),
      },
    });
  }
  const exceptions = exceptionValues(payload["exception"]).map(record);
  const values = exceptions.map((exception) => {
    const type = str(exception["type"]);
    const value = exceptionValueText(exception["value"]);
    const mechanism = exception["mechanism"];
    return {
      type,
      value: value && exceptionMessage(type, value),
      module: str(exception["module"]),
      mechanism:
        mechanism && typeof mechanism === "object"
          ? { ...scalars(mechanism), handled: record(mechanism)["handled"] }
          : undefined,
      stacktrace: hostedStacktrace(exception["stacktrace"]),
    };
  });
  // A message with attach_stacktrace has its stack on the event or on a
  // thread instead.
  const messageStack =
    values.length > 0
      ? undefined
      : (hostedStacktrace(payload["stacktrace"]) ??
        interfaceValues(payload["threads"])
          .map((thread) => hostedStacktrace(thread["stacktrace"]))
          .find(Boolean));
  if (messageStack) {
    values.push({
      type: "Message",
      value: message?.split("\n")[0],
      module: undefined,
      mechanism: undefined,
      stacktrace: messageStack,
    });
  }
  if (values.length > 0) {
    entries.push({ type: "exception", data: { values } });
  }
  const breadcrumbs = interfaceValues(payload["breadcrumbs"]);
  if (breadcrumbs.length > 0) {
    entries.push({
      type: "breadcrumbs",
      data: {
        values: breadcrumbs.map((crumb) => ({
          type: str(crumb["type"]),
          category: str(crumb["category"]),
          level: str(crumb["level"]),
          message:
            crumb["message"] === undefined || crumb["message"] === null
              ? undefined
              : display(crumb["message"]),
          data: scalars(crumb["data"]),
          timestamp: isoTimestamp(crumb["timestamp"]),
        })),
      },
    });
  }
  const sdk = record(payload["sdk"]);
  const sdkName = str(sdk["name"]);
  const release = str(payload["release"]);
  const user = payload["user"];
  return {
    eventID: codeSafe(view.eventId),
    dateReceived: view.receivedAt,
    platform: str(payload["platform"]),
    contexts: Object.fromEntries(
      Object.entries(record(payload["contexts"])).map(([name, context]) => [
        name,
        scalars(context),
      ]),
    ),
    user:
      user && typeof user === "object"
        ? { ...scalars(user), geo: scalars(record(user)["geo"]) }
        : undefined,
    sdk: sdkName
      ? { name: codeSafe(sdkName), version: str(sdk["version"]) }
      : undefined,
    release: release ? { version: release, shortVersion: release } : null,
    tags: tagPairs(payload["tags"]),
    entries,
  } as SentryEvent;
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
  const message = messageText(rawPayload);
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
