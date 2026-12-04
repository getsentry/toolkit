/** Tail formatters for the local dev server. */

import {
  describeEvent,
  isUndecodedEvent,
} from "../../commands/local/event-kind.js";
import {
  exceptionValues,
  frameFile,
} from "../../commands/local/exception-values.js";
import {
  countedSpans,
  groupSpansBySegment,
  type SpanSegment,
} from "../../commands/local/span-segments.js";
import { rawItemEncoding } from "../../commands/local/envelope.js";
import { replaySegmentNumber } from "../../commands/local/event-lookup.js";
import { parseEventTimestamp } from "../../commands/local/timestamp.js";
import {
  formatLocalServerUrl,
  getLocalUiConnectionUrl,
} from "../../commands/local/ui.js";
import { stringifyUnknown } from "../errors.js";
import { logger } from "../logger.js";
import { blue, bold, cyan, green, muted, red, yellow } from "./colors.js";
import { stripAnsi } from "./plain-detect.js";
import type {
  AttributeSource,
  SemanticSpanDisplay,
} from "./semantic-display.js";
import {
  collectSpanAttributes,
  formatSemanticSpanDisplay,
  hasAiAttributes,
  inferSemanticOp,
  mergeTransactionAttributes,
  UNNAMED_SPAN,
} from "./semantic-display.js";

const log = logger.withTag("local-formatter");

/**
 * Characters unsafe for JSON terminal display: C1 control characters
 * (U+0080–U+009F, e.g. CSI=U+009B) and Unicode bidirectional overrides.
 * `JSON.stringify` only escapes C0 (U+0000–U+001F) per RFC 8259;
 * C1 and BiDi pass through unescaped.
 */
const JSON_UNSAFE_RE = /[\x80-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** BiDi-only regex for the full `sanitize()` function. */
const BIDI_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Strip C1 control characters and Unicode BiDi overrides from a string.
 * Used for JSON output where `JSON.stringify` escapes C0 controls but
 * leaves C1 (U+0080–U+009F) and BiDi chars intact — both can cause
 * terminal injection when JSON output is displayed in a terminal.
 */
export function stripBidi(text: string): string {
  return text.replace(JSON_UNSAFE_RE, "");
}

/**
 * Strip ANSI escapes, collapse newlines, and remove C0/C1 control characters
 * so envelope fields can't inject fake log lines or terminal commands.
 */
export function sanitize(text: string): string {
  // Collapse CR, LF, and NEL (U+0085) which terminals treat as line breaks.
  const stripped = stripAnsi(text).replace(/[\r\n\x85]+/g, " ");
  // Strip C0 (0x00-0x1F, 0x7F) and C1 (0x80-0x9F) control characters.
  const noCtrl = stripped.replace(
    // oxlint-disable-next-line no-control-regex -- stripping control chars from untrusted envelope data
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x80-\x9f]/g,
    "",
  );
  // Strip Unicode bidirectional override/isolate characters that can reorder terminal output.
  return noCtrl.replace(BIDI_RE, "");
}

/** Canonical content type for Sentry envelopes. */
export const SENTRY_CONTENT_TYPE = "application/x-sentry-envelope";

/** Output format options for `--format`. */
export const FORMAT_VALUES = ["human", "json", "logfmt"] as const;
export type FormatValue = (typeof FORMAT_VALUES)[number];

/** Formats that print one record per item on stdout instead of human lines. */
export type RecordFormat = Exclude<FormatValue, "human">;

/** Version of the stable, machine-readable local observation record. */
export const LOCAL_EVENT_SCHEMA_VERSION = 1;

/** Envelope item categories that can be filtered via `--filter`. */
export const FILTER_VALUES = ["error", "transaction", "log", "ai"] as const;
export type FilterValue = (typeof FILTER_VALUES)[number];

/** Format a local timestamp as HH:MM:SS from a Sentry timestamp. */
export function formatTime(timestamp?: unknown): string {
  let date: Date;
  if (timestamp) {
    const seconds = parseEventTimestamp(timestamp);
    if (seconds === undefined) {
      return "??:??:??";
    }
    date = new Date(seconds * 1000);
  } else {
    date = new Date();
  }
  return date.toLocaleTimeString("en-US", { hour12: false });
}

/** Whole-millisecond duration between two Sentry timestamps, if both parse. */
function durationMs(start: unknown, end: unknown): number | undefined {
  const startSeconds = parseEventTimestamp(start);
  const endSeconds = parseEventTimestamp(end);
  return startSeconds === undefined || endSeconds === undefined
    ? undefined
    : Math.round((endSeconds - startSeconds) * 1000);
}

/** 32-char lowercase-hex trace ID, as emitted by Sentry SDKs. */
const TRACE_ID_RE = /^[0-9a-f]{32}$/i;

/**
 * Number of leading hex characters shown for a trace ID in human output.
 * Eight characters is enough to visually group spans of the same trace while
 * keeping the tail line compact; the full ID is preserved in JSON output.
 */
const TRACE_ID_SHORT_LEN = 8;

/**
 * Extract the full trace ID from an event item.
 *
 * The trace ID lives in `contexts.trace.trace_id` for errors and transactions.
 * Returns undefined when absent or malformed so callers can omit the token
 * rather than render garbage.
 */
export function extractTraceId(
  event: Record<string, unknown>,
): string | undefined {
  const trace = (event["contexts"] as Record<string, unknown> | undefined)?.[
    "trace"
  ] as { trace_id?: unknown } | undefined;
  const traceId = trace?.trace_id;
  if (typeof traceId === "string" && TRACE_ID_RE.test(traceId)) {
    return traceId.toLowerCase();
  }
  return;
}

/**
 * Build a muted, bracketed short-trace-ID token for tail output, e.g.
 * ` [trace:1a2b3c4d]`. Returns an empty string when no valid trace ID exists.
 */
export function formatTraceIdHint(event: Record<string, unknown>): string {
  const traceId = extractTraceId(event);
  if (!traceId) {
    return "";
  }
  return ` ${muted(`[trace:${traceId.slice(0, TRACE_ID_SHORT_LEN)}]`)}`;
}

/** Level → color map for tail output. */
const LEVEL_COLORS: Record<string, (s: string) => string> = {
  error: (s) => red(bold(s)),
  fatal: (s) => red(bold(s)),
  warning: yellow,
  warn: yellow,
  info: cyan,
  trace: green,
  debug: muted,
};

/** Longest bracketed type label: `[WARNING]` = 9 chars. */
const TYPE_WIDTH = 9;

/** Longest bracketed source label: `[BROWSER]` = 9 chars. */
const SOURCE_WIDTH = 9;

/**
 * Format a type/level label as `[TYPE]` padded to fixed width. Logs send
 * `warn` and events send `warning`; both show as `[WARNING]`.
 */
export function formatType(level: string): string {
  const label = level.toLowerCase() === "warn" ? "warning" : level;
  const tag = `[${sanitize(label).toUpperCase()}]`;
  const colorFn = LEVEL_COLORS[level.toLowerCase()];
  const colored = colorFn ? colorFn(tag) : tag;
  return colored + " ".repeat(Math.max(0, TYPE_WIDTH - tag.length));
}

/** Mobile SDK name substrings. */
const MOBILE_MARKERS = ["cocoa", "android", "react-native", "flutter"];

/**
 * JavaScript SDK name substrings for meta-frameworks that send the same SDK
 * name from the browser and the server. Their spans and logs are placed by
 * browser-only attributes (see {@link hasBrowserAttributes}).
 */
const BOTH_SIDES_JS_MARKERS = [
  "nextjs",
  "remix",
  "astro",
  "nuxt",
  "sveltekit",
  "solidstart",
  "react-router",
  "tanstackstart",
];

/**
 * JavaScript SDK name substrings that only run on the server. Envelope
 * headers carry only the SDK name and version, not `sdk.packages`, so they
 * have to be listed here by name. Other `sentry.javascript.*` SDKs run in the
 * browser.
 */
const SERVER_JS_MARKERS = [
  "node",
  "bun",
  "deno",
  "cloudflare",
  "hono",
  "vercel-edge",
  "aws-serverless",
  "google-cloud-serverless",
  "nestjs",
  "elysia",
  "nitro",
];

/** Source → color map for tail output. */
const SOURCE_COLORS: Record<string, (s: string) => string> = {
  browser: yellow,
  mobile: blue,
  server: cyan,
};

/** Where an item was captured, as shown in the source tag. */
type SourceName = "browser" | "mobile" | "server";

/** Span ops that only the browser SDK creates. */
const BROWSER_OP_RE = /^(?:pageload|navigation|(?:ui|resource|browser)\..+)$/;

/**
 * Whether span or log attributes show the browser SDK made them: a browser
 * op, a `browser.*` attribute (web vitals), a browser instrumentation origin
 * such as `auto.http.browser`, or a session replay ID, which only the browser
 * records. `user_agent.original` doesn't count: the browser SDK sets it on
 * every span, but server SDKs set it from the request too.
 */
function hasBrowserAttributes(attrs: Record<string, unknown>): boolean {
  const op = typeof attrs["sentry.op"] === "string" ? attrs["sentry.op"] : "";
  const origin = attrs["sentry.origin"];
  return (
    BROWSER_OP_RE.test(op) ||
    (typeof origin === "string" && origin.split(".").includes("browser")) ||
    attrs["sentry.replay_id"] !== undefined ||
    Object.keys(attrs).some((key) => key.startsWith("browser."))
  );
}

/**
 * Infer where an item was captured.
 *
 * Event payloads say it directly: server SDKs set a `runtime` context (Node,
 * Cloudflare Workers, Vercel Edge, Bun, Deno) or a non-JavaScript platform,
 * and browser events have `platform: "javascript"` with no runtime. Spans and
 * logs have neither, so they go by SDK name. Only when that name doesn't
 * settle it (a meta-framework such as Next.js, which uses one name on both
 * sides, or no name) are their `attributes` checked for browser-only signs
 * (see {@link hasBrowserAttributes}).
 */
function inferSourceName(
  header: Record<string, unknown>,
  payload?: Record<string, unknown>,
  attributes: Record<string, unknown>[] = [],
): SourceName {
  const sdk = header["sdk"] as { name?: unknown } | undefined;
  const name = typeof sdk?.name === "string" ? sdk.name : "";
  if (MOBILE_MARKERS.some((m) => name.includes(m))) {
    return "mobile";
  }
  const contexts = payload?.["contexts"] as Record<string, unknown> | undefined;
  if (contexts?.["runtime"]) {
    return "server";
  }
  if (typeof payload?.["platform"] === "string") {
    return payload["platform"] === "javascript" ? "browser" : "server";
  }
  const bothSides =
    !name ||
    (name.startsWith("sentry.javascript.") &&
      BOTH_SIDES_JS_MARKERS.some((m) => name.includes(m)));
  if (bothSides) {
    return attributes.some(hasBrowserAttributes) ? "browser" : "server";
  }
  if (
    name.startsWith("sentry.javascript.") &&
    !SERVER_JS_MARKERS.some((m) => name.includes(m))
  ) {
    return "browser";
  }
  return "server";
}

/**
 * Build the source tag for an item, e.g. `[SERVER] `: colored, bracketed, and
 * padded. Pass the event payload, or the attributes of spans and logs, so the
 * item can be placed by what it carries; see {@link inferSourceName}.
 */
export function inferSource(
  header: Record<string, unknown>,
  payload?: Record<string, unknown>,
  attributes?: Record<string, unknown>[],
): string {
  const source = inferSourceName(header, payload, attributes);
  const tag = `[${source.toUpperCase()}]`;
  const colorFn = SOURCE_COLORS[source] ?? cyan;
  return colorFn(tag) + " ".repeat(Math.max(0, SOURCE_WIDTH - tag.length));
}

/** Shape of a single stack frame in the exception value. */
export type StackFrame = {
  filename?: string;
  /** Full path; sentry-go sends only this. */
  abs_path?: string;
  lineno?: number;
  colno?: number;
  function?: string;
  in_app?: boolean;
};

/**
 * Pick the frame to show for a stack. Frames are ordered oldest to newest, so
 * the last in-app frame is the app code closest to the throw (e.g. `onClick`,
 * not React's `dispatchDiscreteEvent`). The browser SDK marks every frame in
 * app, including native ones such as `JSON.parse (<anonymous>)` that have no
 * line, so frames with a file and line come first. Falls back to the newest
 * in-app frame, then the newest frame.
 */
function pickFrame(frames: StackFrame[] | undefined): StackFrame | undefined {
  return (
    frames?.findLast((f) => f.in_app && frameFile(f) && f.lineno) ??
    frames?.findLast((f) => f.in_app) ??
    frames?.at(-1)
  );
}

/**
 * A frame's function name, or undefined for `?`, which SDKs use when the
 * function is anonymous.
 */
function frameFunction(frame: StackFrame | undefined): string | undefined {
  return frame?.function && frame.function !== "?" ? frame.function : undefined;
}

/** Build the `[file:line:col] [func]` suffix for the best stack frame. */
export function formatFrameHint(frames: StackFrame[]): string {
  const frame = pickFrame(frames);
  if (!frame) {
    return "";
  }
  let hint = "";
  const file = frameFile(frame);
  if (file && frame.lineno) {
    const loc = sanitize(
      frame.colno
        ? `${file}:${frame.lineno}:${frame.colno}`
        : `${file}:${frame.lineno}`,
    );
    hint += ` ${muted(`[${loc}]`)}`;
  }
  const fn = frameFunction(frame);
  if (fn) {
    hint += ` ${muted(`[${sanitize(fn)}]`)}`;
  }
  return hint;
}

/** Shape of one exception value in an event's `exception`. */
type ExceptionValue = {
  type?: unknown;
  value?: unknown;
  stacktrace?: { frames?: StackFrame[] };
};

/**
 * What an `event` item reports, read the same way for tail and JSON output.
 *
 * `kind` is `message` for events with no typed exception: `captureMessage`,
 * Python `logging` records, and JavaScript messages that carry only a
 * synthetic stack. It is `invalid`, with level `invalid`, when the payload is
 * not JSON, and `error` otherwise, with the exception type in `errorType`
 * (`Error` when the event names none).
 */
type EventSummary = (
  | { kind: "message" }
  | { kind: "error"; errorType: string }
  | { kind: "invalid" }
) & {
  /** Event level (`fatal`, `error`, `warning`, `info`, `debug`); `error` when unset. */
  level: string;
  /** Exception value or message text. */
  text: string;
  /** Stack of the newest exception, including a message's synthetic stack. */
  frames?: StackFrame[] | undefined;
  /** Logger name, e.g. a Python logger such as `shop.payments`. */
  logger?: string | undefined;
};

/** Summarize an `event` item for its tail line, JSON record, or `event list` entry. */
export function summarizeEvent(event: Record<string, unknown>): EventSummary {
  if (isUndecodedEvent(event)) {
    return {
      kind: "invalid",
      level: "invalid",
      text: "Event payload is not JSON",
    };
  }
  // Exceptions are ordered oldest→newest; the last one is what was thrown.
  const last = exceptionValues(event["exception"]).at(-1) as
    | ExceptionValue
    | undefined;
  const frames = last?.stacktrace?.frames;
  const level =
    typeof event["level"] === "string" && event["level"]
      ? event["level"]
      : "error";
  const logger =
    typeof event["logger"] === "string" && event["logger"]
      ? event["logger"]
      : undefined;
  const { kind, errorType, text } = describeEvent(event);
  if (kind === "message" && text) {
    return { kind: "message", level, text, frames, logger };
  }
  return {
    kind: "error",
    level,
    errorType: errorType ?? "Error",
    text: text ?? "Unknown error",
    frames,
    logger,
  };
}

/**
 * Format an `event` item into a colored one-liner, labeled with its level.
 *
 * Output:
 * - `HH:MM:SS [ERROR]   [SERVER]  TypeError: x is not a function [file.ts:42:5] [handleRequest]`
 * - `HH:MM:SS [WARNING] [BROWSER] Hello from captureMessage [page.js:24:19] [onClick]`
 */
export function formatErrorItem(
  event: Record<string, unknown>,
  header: Record<string, unknown>,
): string {
  const summary = summarizeEvent(event);
  const text = sanitize(summary.text);
  let msg =
    summary.kind === "error" ? `${sanitize(summary.errorType)}: ${text}` : text;

  if (summary.frames?.length) {
    msg += formatFrameHint(summary.frames);
  }

  if (summary.logger) {
    msg += ` ${muted(`[logger:${sanitize(summary.logger)}]`)}`;
  }

  msg += formatTraceIdHint(event);

  const ts = formatTime(event["timestamp"]);
  return `${muted(ts)} ${formatType(summary.level)} ${inferSource(header, event)} ${msg}`;
}

/**
 * A transaction's attributes for its label: its `contexts.trace.data`, with
 * an `http.server` op from `contexts.trace.op` as `sentry.op` when the data
 * has none, so the transaction shows its path like a server span. Other ops
 * stay out: they would make a custom transaction name lose to its URL.
 */
function transactionLabelAttributes(
  event: Record<string, unknown>,
): AttributeSource {
  const attrs = mergeTransactionAttributes(event);
  const trace = (event["contexts"] as Record<string, unknown> | undefined)?.[
    "trace"
  ] as Record<string, unknown> | undefined;
  return attrs["sentry.op"] === undefined && trace?.["op"] === "http.server"
    ? { ...attrs, "sentry.op": "http.server" }
    : attrs;
}

/**
 * Format a transaction event item into a colored one-liner.
 *
 * When OTel semantic attributes are present (e.g. `gen_ai.*`, `mcp.*`,
 * `db.*`), the label is derived from those attributes for richer output.
 * Falls back to the raw transaction name + trace.op otherwise.
 *
 * Output examples:
 * - `HH:MM:SS [TRACE]   [BROWSER] [http.client] GET /api/users [245ms] [3 spans]`
 * - `HH:MM:SS [TRACE]   [SERVER]  [gen_ai] chat anthropic/claude-4-sonnet [1.2s] [5 spans]`
 */
export function formatTransactionItem(
  event: Record<string, unknown>,
  header: Record<string, unknown>,
): string {
  const trace = (event["contexts"] as Record<string, unknown> | undefined)?.[
    "trace"
  ] as { op?: string; status?: string; description?: string } | undefined;
  const txnName =
    typeof event["transaction"] === "string"
      ? event["transaction"]
      : (trace?.description ?? "Transaction");

  // Try semantic display from OTel attributes first
  const attrs = transactionLabelAttributes(event);
  const semantic = formatSemanticSpanDisplay(attrs, sanitize(txnName));

  let msg = sanitize(semantic.label);

  // Append semantic metadata (e.g. model name, status code, error type)
  if (semantic.metadata.length > 0) {
    msg += ` ${semantic.metadata.map((m) => muted(`[${sanitize(m)}]`)).join(" ")}`;
  }

  // Show op tag — prefer semantic category if detected
  const semanticOp = inferSemanticOp(attrs);
  const op = semanticOp ?? trace?.op;
  if (op && op !== "default" && op !== "unknown") {
    msg = `[${sanitize(op)}] ${msg}`;
  }

  const duration = durationMs(event["start_timestamp"], event["timestamp"]);
  if (duration !== undefined) {
    msg += ` ${muted(`[${duration}ms]`)}`;
  }

  const status = trace?.status;
  if (status && status !== "ok") {
    msg += ` ${muted(`[${sanitize(status)}]`)}`;
  }

  const spans = event["spans"] as unknown[] | undefined;
  msg += formatSpanCount(spans?.length ?? 0);

  msg += formatTraceIdHint(event);

  const ts = formatTime(event["timestamp"]);
  return `${muted(ts)} ${formatType("trace")} ${inferSource(header, event)} ${msg}`;
}

/**
 * OTel/Sentry semantic-convention attribute prefixes considered "SDK-default".
 *
 * Attributes under these namespaces are emitted by the SDK or by standard
 * instrumentation (HTTP, DB, GenAI, messaging, …) rather than supplied by the
 * application. Grouping them separately keeps user-custom attributes — the ones
 * a developer is usually debugging — visually distinct and easy to scan.
 */
const SDK_ATTRIBUTE_PREFIXES = [
  "sentry.",
  "gen_ai.",
  "ai.",
  "mcp.",
  "db.",
  "http.",
  "url.",
  "server.",
  "client.",
  "network.",
  "rpc.",
  "messaging.",
  "faas.",
  "cloud.",
  "cloudevents.",
  "aws.s3.",
  "graphql.",
  "feature_flag.",
  "process.",
  "otel.",
  "thread.",
  "code.",
  "exception.",
  "error.",
  "user_agent.",
];

/**
 * Exact log attribute keys that SDKs add on their own: the scope user they
 * copy onto every log, the Python `logging` record's `asctime`, and the
 * `server_time` extra that Django's dev server sets on access logs.
 */
const SDK_LOG_ATTRIBUTE_KEYS = new Set([
  "user.id",
  "user.email",
  "user.name",
  "user.username",
  "user.ip_address",
  "asctime",
  "server_time",
]);

/**
 * Log attribute keys that one SDK adds, keyed by its `sentry.sdk.name`
 * prefix. Other SDKs leave these names free for custom attributes.
 * sentry-rust adds the OS and the active span; sentry-ruby keeps the
 * `parameters:` argument of `Sentry.logger.info` as an attribute.
 */
const SDK_LOG_ATTRIBUTE_KEYS_BY_SDK: readonly [string, ReadonlySet<string>][] =
  [
    ["sentry.rust", new Set(["os.name", "os.version", "parent_span_id"])],
    ["sentry.ruby", new Set(["parameters"])],
  ];

/**
 * A `request` value that is an object repr, like the socket or
 * `WSGIRequest` that Python's `logging` extras put on access logs.
 */
const REQUEST_REPR_RE = /^<(?:WSGIRequest|ASGIRequest|socket)\b/;

/** Two-space indent prefix for nested attribute-table lines. */
const ATTR_INDENT = "  ";

/**
 * Whether an attribute key belongs to the SDK-default group rather than being
 * a user-custom attribute. Matching is case-insensitive against the known
 * semantic-convention prefixes in {@link SDK_ATTRIBUTE_PREFIXES}.
 */
function isSdkAttribute(key: string): boolean {
  const lower = key.toLowerCase();
  return SDK_ATTRIBUTE_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

/**
 * Whether a log attribute was added by the SDK rather than the app. Adds the
 * log-only keys, such as `logger.*` from logging integrations, to
 * {@link isSdkAttribute}; on a span the same keys are custom. A bare `request` counts only when
 * the SDK is Python or the value is an object repr, so an app's own
 * `request` attribute still shows.
 */
function isSdkLogAttribute(
  key: string,
  value: unknown,
  sdkName: string,
): boolean {
  const lower = key.toLowerCase();
  if (
    isSdkAttribute(key) ||
    SDK_LOG_ATTRIBUTE_KEYS.has(lower) ||
    lower.startsWith("logger.")
  ) {
    return true;
  }
  if (lower === "request") {
    return (
      sdkName.startsWith("sentry.python") ||
      (typeof value === "string" && REQUEST_REPR_RE.test(value))
    );
  }
  return SDK_LOG_ATTRIBUTE_KEYS_BY_SDK.some(
    ([sdk, keys]) => sdkName.startsWith(sdk) && keys.has(lower),
  );
}

/**
 * Render a primitive attribute value for the table. Objects and arrays are
 * JSON-encoded; everything else is stringified. The result is sanitized so
 * untrusted envelope data can't inject terminal escapes.
 */
function formatAttrValue(value: unknown): string {
  if (value === null) {
    return "null";
  }
  return sanitize(stringifyUnknown(value));
}

/**
 * Merge transaction-root attributes with all child-span attributes into a
 * single flat map. Root attributes take precedence on key collision because
 * they describe the transaction as a whole; span-level duplicates are
 * lower-signal for a top-level scan.
 */
function collectAllAttributes(
  event: Record<string, unknown>,
): Map<string, unknown> {
  const merged = new Map<string, unknown>();
  const sources: AttributeSource[] = [
    ...collectSpanAttributes(event),
    mergeTransactionAttributes(event),
  ];
  for (const source of sources) {
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined) {
        merged.set(key, value);
      }
    }
  }
  return merged;
}

/**
 * Build an aligned `key  value` table for a group of attributes, sorted
 * alphabetically by key. Keys are padded to a common width so values line up
 * column-for-column. Returns an empty array when the group has no entries.
 */
function formatAttrGroup(
  title: string,
  entries: [string, unknown][],
): string[] {
  if (entries.length === 0) {
    return [];
  }
  const sorted = [...entries].sort(([a], [b]) => a.localeCompare(b));
  const keyWidth = Math.max(...sorted.map(([k]) => sanitize(k).length));
  const lines = [`${ATTR_INDENT}${muted(title)}`];
  for (const [key, value] of sorted) {
    const safeKey = sanitize(key);
    const padded = safeKey.padEnd(keyWidth);
    lines.push(
      `${ATTR_INDENT}${ATTR_INDENT}${cyan(padded)}  ${formatAttrValue(value)}`,
    );
  }
  return lines;
}

/**
 * Render a transaction's span/trace attributes as an indented, scannable
 * table grouped into SDK-default vs user-custom sections. Within each group
 * keys are sorted alphabetically and aligned. Returns an empty array when the
 * transaction carries no attributes.
 *
 * Surfaced under `local serve --attributes`; correlate the rows with the
 * one-liner above them via its `[trace:…]` token.
 */
export function formatAttributeTable(event: Record<string, unknown>): string[] {
  const merged = collectAllAttributes(event);
  if (merged.size === 0) {
    return [];
  }
  const sdk: [string, unknown][] = [];
  const user: [string, unknown][] = [];
  for (const entry of merged) {
    (isSdkAttribute(entry[0]) ? sdk : user).push(entry);
  }
  return [
    ...formatAttrGroup("user attributes", user),
    ...formatAttrGroup("sdk attributes", sdk),
  ];
}

/** Shape of a single log entry inside a log envelope item. */
export type LogEntry = {
  level?: string;
  body?: string;
  timestamp?: number | string;
  attributes?: Record<string, { value?: unknown }>;
};

/**
 * Whether a log attribute key is an SDK-default (`sentry.*`) attribute rather
 * than a user-supplied one. JSON log records leave out `sentry.*` attributes;
 * their content (e.g. trace ID) is surfaced separately.
 */
function isUserLogAttribute(key: string): boolean {
  return !key.startsWith("sentry.");
}

/** Log attributes as a plain `key → value` record. */
function logAttributes(logEntry: LogEntry): Record<string, unknown> {
  return Object.fromEntries(logAttributeEntries(logEntry));
}

/** Log attributes that have a value, as `[key, value]` pairs. */
function logAttributeEntries(logEntry: LogEntry): [string, unknown][] {
  return Object.entries(logEntry.attributes ?? {})
    .filter(([, v]) => v.value !== null && v.value !== undefined)
    .map(([k, v]) => [k, v.value]);
}

/**
 * Split a log's attributes into the app's own and the SDK's, by
 * {@link isSdkLogAttribute}. The SDK name comes from the log's
 * `sentry.sdk.name`, else the envelope header.
 */
function splitLogAttributes(
  logEntry: LogEntry,
  header: Record<string, unknown>,
): { custom: [string, unknown][]; sdk: [string, unknown][] } {
  const fromLog = logEntry.attributes?.["sentry.sdk.name"]?.value;
  const fromHeader = (header["sdk"] as { name?: unknown } | undefined)?.name;
  const name = fromLog ?? fromHeader;
  const sdkName = typeof name === "string" ? name : "";
  const custom: [string, unknown][] = [];
  const sdk: [string, unknown][] = [];
  for (const entry of logAttributeEntries(logEntry)) {
    (isSdkLogAttribute(entry[0], entry[1], sdkName) ? sdk : custom).push(entry);
  }
  return { custom, sdk };
}

/**
 * Extract the trace ID from a log entry's attributes.
 *
 * Logs carry no `contexts.trace`; the trace ID lives in the SDK-default
 * `sentry.trace.trace_id` attribute. Returns undefined when absent or
 * malformed.
 */
function extractLogTraceId(logEntry: LogEntry): string | undefined {
  const traceId = logEntry.attributes?.["sentry.trace.trace_id"]?.value;
  if (typeof traceId === "string" && TRACE_ID_RE.test(traceId)) {
    return traceId.toLowerCase();
  }
  return;
}

/**
 * Format one log entry into a colored tail line.
 *
 * User-supplied attributes are rendered alphabetically by key so repeated log
 * lines align column-for-column and are easy to scan. SDK-default attributes
 * (`sentry.*`, `code.*`, `logger.*`, the scope user, … see
 * {@link isSdkLogAttribute}) are omitted from the inline list; the trace ID
 * is surfaced as a compact `[trace:…]` token instead.
 */
export function formatSingleLog(
  logEntry: LogEntry,
  source: string,
  header: Record<string, unknown> = {},
): string {
  const level = logEntry.level ?? "log";
  let msg = sanitize(logEntry.body ?? "");

  const attrs = splitLogAttributes(logEntry, header)
    .custom.sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => muted(`[${sanitize(k)}=${sanitize(String(v))}]`));
  if (attrs.length > 0) {
    msg += ` ${attrs.join(" ")}`;
  }

  const traceId = extractLogTraceId(logEntry);
  if (traceId) {
    msg += ` ${muted(`[trace:${traceId.slice(0, TRACE_ID_SHORT_LEN)}]`)}`;
  }

  const ts = formatTime(logEntry.timestamp);
  return `${muted(ts)} ${formatType(level)} ${source} ${msg}`;
}

/**
 * Format a log event item. A log envelope item contains an `items` array
 * of individual log entries; each gets its own line.
 *
 * When `showAttributes` is true, each line is followed by a table of the
 * SDK-default attributes that the line leaves out.
 *
 * Output: `HH:MM:SS [INFO]    [SERVER]  User logged in [user_id=1234]`
 */
export function formatLogItem(
  event: Record<string, unknown>,
  header: Record<string, unknown>,
  showAttributes = false,
): string[] {
  const items = event["items"] as LogEntry[] | undefined;
  if (!items?.length) {
    return [];
  }

  // One log batch comes from one SDK client, so any browser log places all.
  const source = inferSource(header, undefined, items.map(logAttributes));
  return items.flatMap((logEntry) => {
    const line = formatSingleLog(logEntry, source, header);
    if (!showAttributes) {
      return [line];
    }
    const { sdk } = splitLogAttributes(logEntry, header);
    return [line, ...formatAttrGroup("sdk attributes", sdk)];
  });
}

/** Shape of a single span in a standalone span envelope item (v2 span streaming). */
export type StreamedSpan = {
  trace_id?: string;
  span_id?: string;
  parent_span_id?: string;
  /** True for the root span of a segment (a request, pageload, or navigation). */
  is_segment?: boolean;
  name?: string;
  start_timestamp?: number | string;
  end_timestamp?: number | string;
  status?: string;
  attributes?: Record<string, { type?: string; value?: unknown }>;
};

/**
 * Flatten typed span attributes (`{ key: { type, value } }`) into a plain
 * `Record<string, unknown>` compatible with the semantic display pipeline.
 */
function flattenSpanAttributes(
  attrs: Record<string, { type?: string; value?: unknown } | null> | undefined,
): Record<string, unknown> {
  if (!attrs) {
    return {};
  }
  const flat: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(attrs)) {
    if (entry?.value !== undefined) {
      flat[key] = entry.value;
    }
  }
  return flat;
}

/** ` [trace:abcd1234]`, muted, for a span with a valid trace ID. */
function formatSpanTraceHint(span: StreamedSpan): string {
  return span.trace_id && TRACE_ID_RE.test(span.trace_id)
    ? ` ${muted(`[trace:${span.trace_id.toLowerCase().slice(0, TRACE_ID_SHORT_LEN)}]`)}`
    : "";
}

/** `[N spans]`, muted, or an empty string for zero. */
function formatSpanCount(count: number, prefix = ""): string {
  return count > 0
    ? ` ${muted(`[${prefix}${count} span${count === 1 ? "" : "s"}]`)}`
    : "";
}

/** A span's label and metadata, from its semantic attributes or its name. */
function spanDisplay(span: StreamedSpan): SemanticSpanDisplay {
  return formatSemanticSpanDisplay(
    flattenSpanAttributes(span.attributes),
    typeof span.name === "string" ? span.name : UNNAMED_SPAN,
  );
}

/**
 * Whether the tail prints a segment group as its head span: the segment
 * span, or the only span of a group whose segment is missing.
 */
function showsHead(group: SpanSegment<StreamedSpan>): boolean {
  return group.isSegment || group.spans.length === 1;
}

/**
 * The label of a segment group's tail line, unsanitized: its head span's
 * label, or the segment name for late spans. `local event list` titles span
 * batches with it, so both name a batch the same way.
 */
export function spanSegmentLabel(group: SpanSegment<StreamedSpan>): string {
  return showsHead(group)
    ? spanDisplay(group.head).label
    : (group.name ?? UNNAMED_SPAN);
}

/**
 * Format a single standalone span into a colored one-liner, using the same
 * semantic rendering as transactions. `spanCount` is a
 * {@link formatSpanCount} marker, such as `[N spans]` for a segment shown
 * with the rest of its batch.
 */
export function formatSingleSpan(
  span: StreamedSpan,
  header: Record<string, unknown>,
  spanCount = "",
): string {
  const flat = flattenSpanAttributes(span.attributes);
  const semantic = spanDisplay(span);

  let msg = sanitize(semantic.label);
  if (semantic.metadata.length > 0) {
    msg += ` ${semantic.metadata.map((m) => muted(`[${sanitize(m)}]`)).join(" ")}`;
  }

  const semanticOp = inferSemanticOp(flat);
  const op =
    semanticOp ??
    (typeof flat["sentry.op"] === "string" ? flat["sentry.op"] : undefined);
  if (op && op !== "default" && op !== "unknown") {
    msg = `[${sanitize(op)}] ${msg}`;
  }

  const duration = durationMs(span.start_timestamp, span.end_timestamp);
  if (duration !== undefined) {
    msg += ` ${muted(`[${duration}ms]`)}`;
  }

  if (span.status && span.status !== "ok") {
    msg += ` ${muted(`[${sanitize(span.status)}]`)}`;
  }

  msg += spanCount + formatSpanTraceHint(span);

  const ts = formatTime(span.end_timestamp);
  return `${muted(ts)} ${formatType("trace")} ${inferSource(header, undefined, [flat])} ${msg}`;
}

/** One tail line for spans whose segment wasn't in the same batch. */
function formatLateSpansLine(
  group: SpanSegment<StreamedSpan>,
  header: Record<string, unknown>,
): string {
  const msg =
    sanitize(spanSegmentLabel(group)) +
    formatSpanCount(countedSpans(group), "+") +
    formatSpanTraceHint(group.head);
  const ts = formatTime(group.head.end_timestamp);
  const source = inferSource(
    header,
    undefined,
    group.spans.map((span) => flattenSpanAttributes(span.attributes)),
  );
  return `${muted(ts)} ${formatType("trace")} ${source} ${msg}`;
}

/** A span's attributes as an indented table, for `--attributes`. */
function formatSpanAttributes(span: StreamedSpan): string[] {
  return formatAttributeTable({
    contexts: { trace: { data: flattenSpanAttributes(span.attributes) } },
  });
}

/**
 * Format a standalone span envelope item, an `items` array of streamed spans
 * (span v2). SDKs send every span of a trace on its own, so the tail prints one
 * line per segment, like a transaction: the segment span with `[N spans]` for
 * the rest of its batch. Spans whose segment wasn't in the same batch (such as
 * web vitals sent after a pageload, or children sent before their segment)
 * print one line named after the segment with `[+N spans]`, or a single such
 * span prints in full with `[+1 span]`, so the counts add up. With
 * `showAttributes`, every span gets its own line and attribute table, segment
 * first.
 */
export function formatSpanItem(
  event: Record<string, unknown>,
  header: Record<string, unknown>,
  showAttributes = false,
): string[] {
  const items = event["items"] as StreamedSpan[] | undefined;
  if (!items?.length) {
    return [];
  }
  return groupSpansBySegment(items).flatMap((group) => {
    const shown = showsHead(group);
    const lines = [
      shown
        ? formatSingleSpan(
            group.head,
            header,
            formatSpanCount(countedSpans(group), group.isSegment ? "" : "+"),
          )
        : formatLateSpansLine(group, header),
    ];
    if (!showAttributes) {
      return lines;
    }
    if (shown) {
      lines.push(...formatSpanAttributes(group.head));
    }
    for (const span of group.spans) {
      if (!(shown && span === group.head)) {
        lines.push(
          formatSingleSpan(span, header),
          ...formatSpanAttributes(span),
        );
      }
    }
    return lines;
  });
}

/**
 * Whether a standalone span item carries AI (GenAI/MCP) activity.
 * Checks all spans in the container for AI-prefixed attributes.
 */
function spanItemHasAiActivity(payload: Record<string, unknown>): boolean {
  const items = payload["items"] as StreamedSpan[] | undefined;
  if (!items?.length) {
    return false;
  }
  for (const span of items) {
    if (hasAiAttributes(flattenSpanAttributes(span.attributes))) {
      return true;
    }
  }
  return false;
}

/** Item types that map to the error formatter. */
export const ERROR_TYPES = new Set(["event", "error"]);

/**
 * Map envelope item `type` to the corresponding `FilterValue`.
 * Standalone `span` items map to `"transaction"` since they represent
 * trace data (the same category transactions occupy).
 * Returns undefined for item types that don't map to a filter category.
 */
export function itemTypeToFilterCategory(
  itemType: string | undefined,
): FilterValue | undefined {
  if (!itemType) {
    return;
  }
  if (ERROR_TYPES.has(itemType)) {
    return "error";
  }
  if (itemType === "transaction" || itemType === "span" || itemType === "log") {
    return itemType === "span" ? "transaction" : itemType;
  }
  return undefined;
}

/** How many replay IDs a tail remembers, oldest dropped first. */
const MAX_SEEN_REPLAYS = 100;

/**
 * Records a replay ID and returns whether the tail has not printed it yet.
 * Items without an ID are always new.
 */
export type ReplayTracker = (replayId: unknown) => boolean;

/**
 * Create the replay IDs one tail has printed a line for. A tail that starts
 * mid-replay sees a later segment first, so this goes by ID, not segment 0.
 */
export function createReplayTracker(): ReplayTracker {
  const seen = new Set<string>();
  return (replayId) => {
    if (typeof replayId !== "string" || !replayId) {
      return true;
    }
    if (seen.has(replayId)) {
      return false;
    }
    seen.add(replayId);
    if (seen.size > MAX_SEEN_REPLAYS) {
      const [oldest] = seen;
      seen.delete(oldest as string);
    }
    return true;
  };
}

/**
 * The `segment_id` on the first line of a replay recording, which the
 * receiver keeps raw because the rest is (usually gzip) rrweb bytes. Only a
 * short prefix is decoded: that line is `{"segment_id":N}`.
 */
function recordingSegmentId(
  itemHeader: Record<string, unknown>,
  payload: Record<string, unknown>,
): number | undefined {
  const data = payload["data"];
  if (typeof data !== "string") {
    return;
  }
  const bytes = Buffer.from(data.slice(0, 64), rawItemEncoding(itemHeader));
  const newline = bytes.indexOf(10);
  try {
    const line: unknown = JSON.parse(
      bytes.subarray(0, newline < 0 ? bytes.length : newline).toString("utf8"),
    );
    return typeof line === "object" && line !== null
      ? replaySegmentNumber((line as Record<string, unknown>)["segment_id"])
      : undefined;
  } catch {
    // A recording without a JSON first line just has no segment number.
    logger.debug("Local replay recording has no JSON segment line.");
    return;
  }
}

/**
 * Format the first `replay_event` the tail sees for a session replay: its
 * short ID, the page in its `urls`, and the segment the tail first saw. The
 * line never updates, so it names where the tail joined, not a count.
 *
 * Output: `HH:MM:SS [REPLAY]  [BROWSER] replay 4d1c5b0e http://localhost:5173/ [from segment 0]`
 */
function formatReplayItem(
  event: Record<string, unknown>,
  header: Record<string, unknown>,
): string {
  const id = typeof event["replay_id"] === "string" ? event["replay_id"] : "";
  const url = Array.isArray(event["urls"]) ? event["urls"][0] : undefined;
  const segment = replaySegmentNumber(event["segment_id"]);
  let msg = `replay ${sanitize(id.slice(0, TRACE_ID_SHORT_LEN))}`;
  if (typeof url === "string" && url) {
    msg += ` ${sanitize(url)}`;
  }
  if (segment !== undefined) {
    msg += ` ${muted(`[from segment ${segment}]`)}`;
  }
  const ts = formatTime(event["timestamp"]);
  return `${muted(ts)} ${formatType("replay")} ${inferSource(header, event)} ${msg}`;
}

/** Produce a fallback one-liner for unparseable or unsupported items. */
export function formatFallbackLine(label: string): string {
  return `${muted(formatTime())} ${cyan("•")} ${bold(sanitize(label))}`;
}

/**
 * Say why an envelope prints no events. Relay rejects these too; the receiver
 * keeps the raw bytes, but without this line the tail looks like it got an
 * empty envelope.
 */
function formatUndecodedEnvelopeLine(label: string): string {
  return `${muted(formatTime())} ${formatType("invalid")} ${bold(sanitize(label))} could not be decoded: an item is cut off or malformed`;
}

/** Resolve a human label for a completely unparseable envelope. */
export function resolveUnparseableLabel(container: {
  getContentType: () => string;
  getEventTypes: () => string[] | null;
}): string {
  const types = container.getEventTypes();
  if (types && types.length > 0) {
    return types.join("+");
  }
  const ct = container.getContentType();
  return ct === "application/x-sentry-envelope" ? "envelope" : ct;
}

/** Strip BiDi from a string value, returning undefined for non-strings. */
function jsonSafe(value: unknown): string | undefined {
  return typeof value === "string" ? stripBidi(value) : undefined;
}

/** Normalize an SDK identity that may be represented by a UUID object. */
function jsonSafeIdentifier(value: unknown): string | undefined {
  if (typeof value === "string") {
    return stripBidi(value);
  }
  if (value === null || typeof value !== "object") {
    return;
  }

  try {
    // UUID objects override toString(); the base Object result is rejected below.
    // oxlint-disable-next-line typescript/no-base-to-string
    const identifier = value.toString();
    if (identifier === "[object Object]") {
      return;
    }
    return stripBidi(identifier);
  } catch {
    log.debug("Could not serialize local envelope identity");
  }
  return undefined;
}

/** Strip ANSI escapes, C1 controls, and BiDi overrides from a JSON string. */
function jsonText(value: string): string {
  return stripBidi(stripAnsi(value));
}

/**
 * Remove terminal-affecting characters from every string in an observation.
 *
 * Envelope payloads are untrusted, and `JSON.stringify()` does not escape C1
 * controls or BiDi overrides. Colored log formatters (werkzeug, uvicorn) also
 * put ANSI escapes in log text and attributes, which mean nothing to a JSON
 * reader. Normalizing the final record in one place keeps new JSON fields
 * from accidentally bypassing the terminal-safety contract.
 */
function sanitizeJsonValue(value: unknown): unknown {
  if (typeof value === "string") {
    return jsonText(value);
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeJsonValue);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [
        jsonText(key),
        sanitizeJsonValue(nestedValue),
      ]),
    );
  }
  return value;
}

/** One versioned local observation: a JSON or logfmt record. */
type LocalObservation = Record<string, unknown>;

/** Build one versioned local observation with terminal-safe strings. */
function buildObservation(
  observation: Record<string, unknown>,
  payload: Record<string, unknown>,
  header: Record<string, unknown>,
): LocalObservation {
  return sanitizeJsonValue({
    schema_version: LOCAL_EVENT_SCHEMA_VERSION,
    envelope_id: jsonSafeIdentifier(header["__spotlight_envelope_id"]),
    event_id: jsonSafe(payload["event_id"]) ?? jsonSafe(header["event_id"]),
    ...observation,
  }) as LocalObservation;
}

/** A logfmt value that needs no quotes: no spaces, quotes, `=`, backslashes, or controls. */
const LOGFMT_BARE_RE = /^[^\s"=\\\p{Cc}]+$/u;

/** Characters a logfmt key cannot hold. */
const LOGFMT_KEY_UNSAFE_RE = /[\s"=\\\p{Cc}]/gu;

/**
 * The `key=value` pairs of one observation. Nested objects and arrays
 * flatten into dotted keys (`attributes.user_id`, `metadata.0`), and
 * missing values are left out, as JSON leaves out `undefined`.
 */
function logfmtPairs(value: unknown, key: string): string[] {
  if (value === undefined || value === null) return [];
  if (typeof value === "object") {
    return Object.entries(value).flatMap(([name, nested]) =>
      logfmtPairs(nested, key ? `${key}.${name}` : name),
    );
  }
  // Records hold only JSON values, so this is a number or boolean.
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const encoded = LOGFMT_BARE_RE.test(text) ? text : JSON.stringify(text);
  return [`${key.replace(LOGFMT_KEY_UNSAFE_RE, "_")}=${encoded}`];
}

/** Encode each record format's observation as one line. */
const RECORD_ENCODERS: Record<RecordFormat, (o: LocalObservation) => string> = {
  json: (observation) => JSON.stringify(observation),
  logfmt: (observation) => logfmtPairs(observation, "").join(" "),
};

/**
 * Format an `event` item as a JSON object, including the best stack frame.
 * Exceptions get `type: "error"` and an `error_type`; messages get
 * `type: "message"` and no `error_type`. An item that is not JSON gets
 * `type: "invalid"` and `level: "invalid"`.
 */
function errorObservation(
  payload: Record<string, unknown>,
  header: Record<string, unknown>,
): LocalObservation {
  const summary = summarizeEvent(payload);
  const frame = pickFrame(summary.frames);
  return buildObservation(
    {
      type: summary.kind,
      timestamp: parseEventTimestamp(payload["timestamp"]),
      trace_id: extractTraceId(payload),
      level: summary.level,
      error_type: summary.kind === "error" ? summary.errorType : undefined,
      message: summary.text,
      logger: summary.logger,
      filename: jsonSafe(frame && frameFile(frame)),
      lineno: frame?.lineno,
      colno: frame?.colno,
      function: jsonSafe(frameFunction(frame)),
      source: inferSourceName(header, payload),
    },
    payload,
    header,
  );
}

/**
 * Build the `{ user, sdk }` attribute split for JSON output. Each side is a
 * sorted object of stringified values, omitted (undefined) when empty so the
 * envelope stays compact when `--attributes` isn't requested.
 */
function buildJsonAttributes(payload: Record<string, unknown>): {
  user?: Record<string, string> | undefined;
  sdk?: Record<string, string> | undefined;
} {
  const merged = collectAllAttributes(payload);
  const user: Record<string, string> = {};
  const sdk: Record<string, string> = {};
  for (const [key, value] of [...merged].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const target = isSdkAttribute(key) ? sdk : user;
    target[stripBidi(key)] = stripBidi(formatAttrValue(value));
  }
  return {
    user: Object.keys(user).length > 0 ? user : undefined,
    sdk: Object.keys(sdk).length > 0 ? sdk : undefined,
  };
}

/**
 * Format a transaction item as a JSON object.
 *
 * When `includeAttributes` is true, a grouped `attributes` object (`user` /
 * `sdk`) is added so automation can inspect the full span attribute bag.
 */
function transactionObservation(
  payload: Record<string, unknown>,
  header: Record<string, unknown>,
  includeAttributes = false,
): LocalObservation {
  const trace = (payload["contexts"] as Record<string, unknown> | undefined)?.[
    "trace"
  ] as Record<string, unknown> | undefined;
  const attrs = transactionLabelAttributes(payload);
  const semantic = formatSemanticSpanDisplay(
    attrs,
    stringifyUnknown(
      payload["transaction"] ?? trace?.["description"] ?? "Transaction",
    ),
  );
  return buildObservation(
    {
      type: "transaction",
      timestamp: parseEventTimestamp(payload["timestamp"]),
      trace_id: extractTraceId(payload),
      op: inferSemanticOp(attrs) ?? trace?.["op"],
      label: stripBidi(semantic.label),
      metadata:
        semantic.metadata.length > 0
          ? semantic.metadata.map(stripBidi)
          : undefined,
      duration_ms: durationMs(payload["start_timestamp"], payload["timestamp"]),
      status: trace?.["status"],
      span_count: (payload["spans"] as unknown[] | undefined)?.length,
      attributes: includeAttributes ? buildJsonAttributes(payload) : undefined,
      source: inferSourceName(header, payload),
    },
    payload,
    header,
  );
}

/**
 * Format a log item as JSON objects (one per entry).
 *
 * `attributes` holds the custom attributes, like the tail line. When
 * `includeAttributes` is true it also holds the SDK-default ones, except
 * `sentry.*`, whose content (e.g. trace ID) is surfaced separately.
 */
function logObservations(
  payload: Record<string, unknown>,
  header: Record<string, unknown>,
  includeAttributes = false,
): LocalObservation[] {
  const items = payload["items"] as LogEntry[] | undefined;
  if (!items?.length) {
    return [];
  }
  const source = inferSourceName(header, undefined, items.map(logAttributes));
  return items.map((entry) =>
    buildObservation(
      {
        type: "log",
        timestamp: parseEventTimestamp(entry.timestamp),
        trace_id: extractLogTraceId(entry),
        level: entry.level ?? "log",
        message: stripBidi(entry.body ?? ""),
        attributes: entry.attributes
          ? jsonLogAttributes(entry, header, includeAttributes)
          : undefined,
        source,
      },
      payload,
      header,
    ),
  );
}

/**
 * A log's attributes for its JSON record: the custom ones, plus the SDK ones
 * (except `sentry.*`) when `includeAttributes` is true.
 */
function jsonLogAttributes(
  entry: LogEntry,
  header: Record<string, unknown>,
  includeAttributes: boolean,
): Record<string, unknown> {
  const { custom, sdk } = splitLogAttributes(entry, header);
  const entries = includeAttributes
    ? [...custom, ...sdk.filter(([k]) => isUserLogAttribute(k))]
    : custom;
  return Object.fromEntries(entries);
}

/** Format a standalone span item as JSON objects (one per span). */
function spanObservations(
  payload: Record<string, unknown>,
  header: Record<string, unknown>,
  includeAttributes = false,
): LocalObservation[] {
  const items = payload["items"] as StreamedSpan[] | undefined;
  if (!items?.length) {
    return [];
  }
  return items.map((span) => {
    const flat = flattenSpanAttributes(span.attributes);
    const semantic = spanDisplay(span);
    return buildObservation(
      {
        type: "span",
        timestamp: parseEventTimestamp(span.end_timestamp),
        trace_id: span.trace_id,
        span_id: span.span_id,
        op: inferSemanticOp(flat) ?? flat["sentry.op"],
        label: stripBidi(semantic.label),
        metadata:
          semantic.metadata.length > 0
            ? semantic.metadata.map(stripBidi)
            : undefined,
        duration_ms: durationMs(span.start_timestamp, span.end_timestamp),
        status: span.status,
        attributes: includeAttributes
          ? buildJsonAttributes({ contexts: { trace: { data: flat } } })
          : undefined,
        source: inferSourceName(header, undefined, [flat]),
      },
      payload,
      header,
    );
  });
}

/**
 * Format a single envelope item as record lines: NDJSON, or logfmt with the
 * same fields.
 *
 * Produces a compact record per item with `type`, `timestamp`,
 * and item-specific fields. Designed for machine consumption by AI
 * coding agents and automation tools.
 *
 * Unlike the human formatters, JSON output does not use the full
 * `sanitize()`. `JSON.stringify()` escapes C0 control characters
 * (U+0000–U+001F) but leaves C1 controls (U+0080–U+009F) and BiDi overrides
 * intact. Every string loses those and its ANSI escapes, preventing terminal
 * injection when JSON output is viewed in a terminal, while preserving the
 * original data structure for downstream consumers.
 */
export function formatItemRecords(
  itemType: string | undefined,
  payload: Record<string, unknown>,
  header: Record<string, unknown>,
  {
    showAttributes = false,
    itemHeader = {},
    format = "json",
  }: {
    showAttributes?: boolean;
    itemHeader?: Record<string, unknown>;
    format?: RecordFormat;
  } = {},
): string[] {
  return itemObservations(
    itemType,
    payload,
    header,
    showAttributes,
    itemHeader,
  ).map((observation) => RECORD_ENCODERS[format](observation));
}

/** The observations of one envelope item, one per log or span. */
function itemObservations(
  itemType: string | undefined,
  payload: Record<string, unknown>,
  header: Record<string, unknown>,
  showAttributes: boolean,
  itemHeader: Record<string, unknown>,
): LocalObservation[] {
  if (itemType && ERROR_TYPES.has(itemType)) {
    return [errorObservation(payload, header)];
  }
  if (itemType === "transaction") {
    return [transactionObservation(payload, header, showAttributes)];
  }
  if (itemType === "span") {
    return spanObservations(payload, header, showAttributes);
  }
  if (itemType === "log") {
    return logObservations(payload, header, showAttributes);
  }
  // Every segment of a replay carries the replay ID as its event ID, so the
  // segment number is what tells the records apart.
  if (itemType === "replay_event" || itemType === "replay_recording") {
    return [
      buildObservation(
        {
          type: itemType,
          timestamp: parseEventTimestamp(payload["timestamp"]),
          replay_id:
            jsonSafe(payload["replay_id"]) ?? jsonSafe(header["event_id"]),
          segment_id:
            itemType === "replay_event"
              ? replaySegmentNumber(payload["segment_id"])
              : recordingSegmentId(itemHeader, payload),
        },
        payload,
        header,
      ),
    ];
  }
  return [
    buildObservation(
      {
        type: itemType ?? "unknown",
        timestamp: parseEventTimestamp(payload["timestamp"]),
      },
      payload,
      header,
    ),
  ];
}

/**
 * Format a single envelope item into one or more output lines.
 *
 * When `showAttributes` is true, transaction items are followed by an indented
 * attribute table (see {@link formatAttributeTable}). A tail passes its own
 * `replays` so each session replay prints once.
 */
export function formatItem(
  itemType: string | undefined,
  payload: Record<string, unknown>,
  header: Record<string, unknown>,
  fallbackLabel: string,
  {
    showAttributes = false,
    replays = createReplayTracker(),
  }: { showAttributes?: boolean; replays?: ReplayTracker } = {},
): string[] {
  if (itemType && ERROR_TYPES.has(itemType)) {
    return [formatErrorItem(payload, header)];
  }
  if (itemType === "transaction") {
    const lines = [formatTransactionItem(payload, header)];
    if (showAttributes) {
      lines.push(...formatAttributeTable(payload));
    }
    return lines;
  }
  if (itemType === "span") {
    return formatSpanItem(payload, header, showAttributes);
  }
  if (itemType === "log") {
    return formatLogItem(payload, header, showAttributes);
  }
  // Active replays send a replay_event and a recording every few seconds;
  // only the first segment the tail sees gets a line.
  if (itemType === "replay_event") {
    return replays(payload["replay_id"])
      ? [formatReplayItem(payload, header)]
      : [];
  }
  if (itemType === "replay_recording") {
    return [];
  }
  return [formatFallbackLine(fallbackLabel)];
}

/**
 * Check whether an item should be shown given active filters.
 *
 * When `payload` is provided and the `ai` filter is active, transactions
 * are checked for GenAI/MCP OTel attributes.
 */
export function isItemIncluded(
  itemType: string | undefined,
  activeFilters: ReadonlySet<FilterValue>,
  payload?: Record<string, unknown>,
): boolean {
  if (activeFilters.size === 0) {
    return true;
  }
  const category = itemTypeToFilterCategory(itemType);
  if (category !== undefined && activeFilters.has(category)) {
    return true;
  }
  // The "ai" filter matches transactions and standalone spans with GenAI or MCP attributes.
  if (activeFilters.has("ai") && payload) {
    if (itemType === "transaction") {
      return transactionHasAiActivity(payload);
    }
    if (itemType === "span") {
      return spanItemHasAiActivity(payload);
    }
  }
  return false;
}

/**
 * Whether a transaction carries GenAI or MCP activity.
 *
 * Checks the trace-root attributes first, then falls back to scanning child
 * span attributes. The Vercel AI SDK and similar instrumentations attach
 * `gen_ai.*` attributes to child spans of an HTTP handler transaction (e.g.
 * `POST /api/ai/chat`), so root-only detection misses them.
 *
 * Detection matches the full `gen_ai.*`/`mcp.*` namespace by key prefix rather
 * than only the op-defining keys ({@link inferSemanticOp}) — a span carrying
 * just `gen_ai.request.model` or `gen_ai.usage.input_tokens` is still AI
 * activity the filter must surface.
 */
function transactionHasAiActivity(payload: Record<string, unknown>): boolean {
  if (hasAiAttributes(mergeTransactionAttributes(payload))) {
    return true;
  }
  for (const spanAttrs of collectSpanAttributes(payload)) {
    if (hasAiAttributes(spanAttrs)) {
      return true;
    }
  }
  return false;
}

/**
 * Housekeeping item types an SDK sends on its own, even when nothing else
 * reaches Sentry Local. Every other type counts as telemetry, so item types
 * that SDKs add later count without a change here.
 */
const NOT_TELEMETRY_ITEM_TYPES = new Set([
  "session",
  "sessions",
  "client_report",
]);

/**
 * Whether an envelope shows the app is set up: it holds an item the active
 * filters let through, or, with no filters, any item that is not
 * housekeeping. An event that is not JSON never counts, even though the tail
 * shows it under `-f error`.
 */
export function envelopeHasTelemetry(
  container: {
    getParsedEnvelope: () => {
      envelope: [Record<string, unknown>, [{ type?: string }, unknown][]];
    } | null;
  },
  activeFilters: ReadonlySet<FilterValue>,
): boolean {
  const items = container.getParsedEnvelope()?.envelope[1] ?? [];
  return items.some(([{ type }, payload]) => {
    const item = payload as Record<string, unknown>;
    if (ERROR_TYPES.has(type ?? "") && isUndecodedEvent(item)) {
      return false;
    }
    return activeFilters.size > 0
      ? isItemIncluded(type, activeFilters, item)
      : type !== undefined && !NOT_TELEMETRY_ITEM_TYPES.has(type);
  });
}

/**
 * Format a freshly received envelope as record lines in `format`.
 *
 * Each item produces one record line. Filtering works identically to
 * the human formatter.
 */
export function formatEnvelopeRecords(
  container: {
    getParsedEnvelope: () => {
      envelope: [Record<string, unknown>, [{ type?: string }, unknown][]];
    } | null;
    getContentType: () => string;
    getEventTypes: () => string[] | null;
  },
  activeFilters: ReadonlySet<FilterValue>,
  showAttributes = false,
  format: RecordFormat = "json",
): string[] {
  const parsed = container.getParsedEnvelope();
  if (!parsed) {
    return [];
  }

  const [header, items] = parsed.envelope;
  const lines: string[] = [];
  for (const [itemHeader, itemPayload] of items) {
    const payload = itemPayload as Record<string, unknown>;
    if (!isItemIncluded(itemHeader.type, activeFilters, payload)) {
      continue;
    }
    lines.push(
      ...formatItemRecords(itemHeader.type, payload, header, {
        showAttributes,
        itemHeader,
        format,
      }),
    );
  }
  return lines;
}

/**
 * Format a freshly received envelope for terminal output.
 *
 * When `activeFilters` is non-empty, only items whose category matches
 * one of the filter values are rendered; non-matching items are silently
 * dropped. When empty, all items are shown. A tail passes its own `replays`
 * so each session replay prints once.
 */
export function formatEnvelopeLines(
  container: {
    getParsedEnvelope: () => {
      envelope: [Record<string, unknown>, [{ type?: string }, unknown][]];
    } | null;
    getContentType: () => string;
    getEventTypes: () => string[] | null;
  },
  activeFilters: ReadonlySet<FilterValue>,
  showAttributes = false,
  replays: ReplayTracker = createReplayTracker(),
): string[] {
  const parsed = container.getParsedEnvelope();
  if (!parsed) {
    if (activeFilters.size > 0) {
      return [];
    }
    return [formatUndecodedEnvelopeLine(resolveUnparseableLabel(container))];
  }

  const [header, items] = parsed.envelope;
  const lines: string[] = [];
  for (const [itemHeader, itemPayload] of items) {
    const payload = itemPayload as Record<string, unknown>;
    if (!isItemIncluded(itemHeader.type, activeFilters, payload)) {
      continue;
    }
    lines.push(
      ...formatItem(
        itemHeader.type,
        payload,
        header,
        itemHeader.type ?? container.getContentType(),
        { showAttributes, replays },
      ),
    );
  }

  // Items can print nothing on purpose (later replay segments), so the
  // fallback line is only for an envelope with no items and no active
  // filters.
  if (lines.length > 0 || items.length > 0 || activeFilters.size > 0) {
    return lines;
  }
  return [formatFallbackLine(resolveUnparseableLabel(container))];
}

/** Human control-plane summaries add a viewer link without altering JSON data. */
export function formatLocalControlResult(
  data: Record<string, unknown>,
): string {
  const daemon =
    data["daemon"] &&
    typeof data["daemon"] === "object" &&
    !Array.isArray(data["daemon"])
      ? (data["daemon"] as Record<string, unknown>)
      : data;
  const receiverUrl =
    typeof data["streamUrl"] === "string"
      ? data["streamUrl"]
      : typeof daemon["host"] === "string" && typeof daemon["port"] === "number"
        ? formatLocalServerUrl(daemon["host"], daemon["port"])
        : undefined;
  const hint = receiverUrl ? formatLocalViewerHint(receiverUrl) : undefined;
  return JSON.stringify(data, null, 2) + (hint ? `\n\n${hint}` : "");
}

/** Point human Local command output to a credential-free receiver connection. */
export function formatLocalViewerHint(receiverUrl: string): string | undefined {
  const url = getLocalUiConnectionUrl(receiverUrl);
  return url ? `View events at ${url}` : undefined;
}

/** Streaming commands cannot defer their hint until the generator returns. */
export function printLocalViewerHint(
  receiverUrl: string,
  format: FormatValue,
): void {
  if (format !== "human") return;
  const hint = formatLocalViewerHint(receiverUrl);
  if (hint) logger.info(hint);
}
