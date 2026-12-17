/**
 * Human output for `local trace view`: a summary like the hosted
 * `trace view`, then the span tree in its `op — description (duration)`
 * format, with failed spans marked and errors and logs under their spans.
 * `--json` prints the control plane's answer as is.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type {
  LocalTraceError,
  LocalTraceLog,
  LocalTraceSpan,
  LocalTraceView,
} from "../../commands/local/trace-tree.js";
import { red } from "./colors.js";
import { plainSafeMuted } from "./human.js";
import { isFailedSpanStatus, sanitize } from "./local.js";
import { mdKvTable, renderMarkdown } from "./markdown.js";
import { isPlainOutput } from "./plain-detect.js";
import { formatLocalDateTime } from "./time-utils.js";
import { formatTraceDuration } from "./trace.js";

/** A child line in the tree, placed by when it happened. */
type TreeEntry =
  | { kind: "span"; time: number | undefined; span: LocalTraceSpan }
  | { kind: "error"; time: number | undefined; error: LocalTraceError }
  | { kind: "log"; time: number | undefined; log: LocalTraceLog };

function plainSafeRed(text: string): string {
  return isPlainOutput() ? text : red(text);
}

/** `N spans` or `N spans, M failed`. */
export function formatSpanCounts(
  spanCount: number,
  failedSpanCount: number,
): string {
  const spans = `${spanCount} span${spanCount === 1 ? "" : "s"}`;
  return failedSpanCount > 0 ? `${spans}, ${failedSpanCount} failed` : spans;
}

function formatSummary(view: LocalTraceView): string {
  const rows: [string, string][] = [];
  if (view.root) {
    const op = view.rootOp ? `[\`${tableCell(sanitize(view.rootOp))}\`] ` : "";
    rows.push(["Root", `${op}${tableCell(sanitize(view.root))}`]);
  }
  rows.push([
    "Duration",
    view.durationMs === undefined ? "—" : formatTraceDuration(view.durationMs),
  ]);
  rows.push(["Spans", formatSpanCounts(view.spanCount, view.failedSpanCount)]);
  rows.push(["Errors", String(view.errorCount)]);
  rows.push(["Logs", String(view.logCount)]);
  if (view.startTimestamp !== undefined) {
    rows.push(["Started", formatLocalDateTime(view.startTimestamp * 1000)]);
  }
  return renderMarkdown(`## Trace \`${view.traceId}\`\n\n${mdKvTable(rows)}\n`);
}

function entries(
  spans: readonly LocalTraceSpan[],
  errors: readonly LocalTraceError[] = [],
  logs: readonly LocalTraceLog[] = [],
): TreeEntry[] {
  return [
    ...spans.map((span): TreeEntry => ({
      kind: "span",
      time: span.start_timestamp,
      span,
    })),
    ...errors.map((error): TreeEntry => ({
      kind: "error",
      time: error.timestamp,
      error,
    })),
    ...logs.map((log): TreeEntry => ({
      kind: "log",
      time: log.timestamp,
      log,
    })),
  ].sort(
    (a, b) =>
      (a.time ?? Number.POSITIVE_INFINITY) -
      (b.time ?? Number.POSITIVE_INFINITY),
  );
}

function spanLine(span: LocalTraceSpan): string {
  const op = sanitize(span.op || "unknown");
  const description = sanitize(
    span.description || span.transaction || "(no description)",
  );
  let line = `${plainSafeMuted(op)} — ${description}`;
  if (span.end_timestamp !== undefined) {
    const ms = (span.end_timestamp - span.start_timestamp) * 1000;
    if (ms >= 0) line += `  ${plainSafeMuted(`(${formatTraceDuration(ms)})`)}`;
  }
  if (isFailedSpanStatus(span.status)) {
    line += `  ${plainSafeRed(`✗ ${sanitize(span.status ?? "")}`)}`;
  }
  return `${line}  ${plainSafeMuted(span.span_id)}`;
}

function errorLine(error: LocalTraceError): string {
  const id = error.eventId ? `  ${plainSafeMuted(error.eventId)}` : "";
  return `${plainSafeRed(`! ${sanitize(error.level ?? "error")}`)} — ${sanitize(error.title)}${id}`;
}

function logLine(log: LocalTraceLog): string {
  return `${plainSafeMuted(`log ${sanitize(log.level ?? "info")}`)} — ${sanitize(log.body)}`;
}

function formatEntries(
  list: readonly TreeEntry[],
  prefix: string,
  lines: string[],
): void {
  for (const [index, entry] of list.entries()) {
    const isLast = index === list.length - 1;
    const branch = `${prefix}${isLast ? "└─" : "├─"} `;
    if (entry.kind === "error") {
      lines.push(branch + errorLine(entry.error));
    } else if (entry.kind === "log") {
      lines.push(branch + logLine(entry.log));
    } else {
      lines.push(branch + spanLine(entry.span));
      formatEntries(
        entries(entry.span.children, entry.span.errors, entry.span.logs),
        prefix + (isLast ? "   " : "│  "),
        lines,
      );
    }
  }
}

/** Format `local trace view` output: the summary and the span tree. */
export function formatLocalTraceView(data: Record<string, unknown>): string {
  const view = data as LocalTraceView;
  const lines = [formatSummary(view)];
  const top = entries(view.spans, view.errors, view.logs);
  if (top.length > 0) {
    lines.push("", plainSafeMuted("─── Span Tree ───"), "");
    formatEntries(top, "", lines);
  }
  return lines.join("\n");
}
