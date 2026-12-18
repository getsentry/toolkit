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
import type { SentryEvent } from "../../types/index.js";
import { formatEventDetails, plainSafeMuted } from "./human.js";
import { formatItem, sanitize } from "./local.js";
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
  return typeof value === "number" ? value : undefined;
}

/**
 * An SDK stack frame in the hosted API's shape. The SDK sends snake_case
 * fields and source lines as `pre_context`, `context_line` and
 * `post_context`; the hosted frame has camelCase fields and numbered lines.
 */
function hostedFrame(frame: Record<string, unknown>) {
  const lineNo = num(frame["lineno"]);
  const pre = Array.isArray(frame["pre_context"]) ? frame["pre_context"] : [];
  const post = Array.isArray(frame["post_context"])
    ? frame["post_context"]
    : [];
  const line = frame["context_line"];
  const context: [number, string][] =
    lineNo !== undefined && typeof line === "string"
      ? [...pre, line, ...post].map((code, index) => [
          lineNo - pre.length + index,
          String(code),
        ])
      : [];
  return {
    filename: text(frame["filename"]),
    absPath: text(frame["abs_path"]),
    module: text(frame["module"]),
    package: text(frame["package"]),
    function: text(frame["function"]),
    lineNo,
    colNo: num(frame["colno"]),
    inApp: frame["in_app"] === true,
    context: context.length > 0 ? context : undefined,
    vars:
      frame["vars"] && typeof frame["vars"] === "object"
        ? record(frame["vars"])
        : undefined,
    instructionAddr: text(frame["instruction_addr"]),
  };
}

/** The SDK's `values` list of an interface such as `exception`, or its array form. */
function interfaceValues(value: unknown): Record<string, unknown>[] {
  const values = Array.isArray(value) ? value : record(value)["values"];
  return Array.isArray(values) ? values.map(record) : [];
}

/**
 * An SDK error or message event in the hosted API's shape, so
 * {@link formatEventDetails} draws it like the hosted `event view`.
 */
function hostedEvent(
  payload: Record<string, unknown>,
  view: LocalEventView,
): SentryEvent {
  const entries: unknown[] = [];
  const request = record(payload["request"]);
  if (text(request["url"])) {
    entries.push({ type: "request", data: request });
  }
  const exceptions = interfaceValues(payload["exception"]);
  if (exceptions.length > 0) {
    entries.push({
      type: "exception",
      data: {
        values: exceptions.map((exception) => {
          const frames = record(exception["stacktrace"])["frames"];
          return {
            type: text(exception["type"]),
            value: text(exception["value"]),
            module: text(exception["module"]),
            mechanism: exception["mechanism"]
              ? record(exception["mechanism"])
              : undefined,
            stacktrace: Array.isArray(frames)
              ? { frames: frames.map((frame) => hostedFrame(record(frame))) }
              : undefined,
          };
        }),
      },
    });
  }
  const breadcrumbs = interfaceValues(payload["breadcrumbs"]);
  if (breadcrumbs.length > 0) {
    entries.push({
      type: "breadcrumbs",
      data: {
        values: breadcrumbs.map((crumb) => ({
          ...crumb,
          timestamp: isoTimestamp(crumb["timestamp"]),
        })),
      },
    });
  }
  const sdk = record(payload["sdk"]);
  const release = text(payload["release"]);
  return {
    eventID: view.eventId,
    dateReceived: view.receivedAt,
    platform: text(payload["platform"]),
    contexts: record(payload["contexts"]),
    user: payload["user"] ? record(payload["user"]) : undefined,
    sdk: text(sdk["name"])
      ? { name: text(sdk["name"]), version: text(sdk["version"]) }
      : undefined,
    release: release ? { version: release, shortVersion: release } : null,
    tags: Object.entries(record(payload["tags"])).map(([key, value]) => ({
      key,
      value: String(value),
    })),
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
  if (view.traceId) rows.push(["Trace", `\`${view.traceId}\``]);
  if (view.timestamp) {
    rows.push(["Time", formatLocalDateTime(view.timestamp)]);
  }
  if (view.receivedAt) {
    rows.push(["Received", formatLocalDateTime(view.receivedAt)]);
  }
  return renderMarkdown(
    `## Event \`${view.eventId}\`\n\n${rows.length > 0 ? `${mdKvTable(rows)}\n` : ""}`,
  );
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
  const sections = [
    event
      ? formatEventDetails(
          hostedEvent(event.payload, view),
          view.title ?? "Event",
        )
      : formatSummary(view),
  ];
  // The event above already shows its own item.
  const lines = items
    .filter((item) => item !== event)
    .flatMap(({ type, payload }) =>
      formatItem(type, payload, header, type ?? "unknown"),
    );
  if (lines.length > 0) {
    sections.push("", plainSafeMuted("─── Items ───"), "", ...lines);
  }
  return sections.join("\n");
}
