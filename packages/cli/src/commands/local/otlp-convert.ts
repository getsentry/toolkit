/**
 * OTLP spans and log records to Sentry span v2 and log items, ported from
 * Relay at getsentry/relay@ddfba7e8bb1bda5ff9e410c062443227e426bc26:
 * `relay-spans/src/otel_to_sentry_v2.rs` (`otel_to_sentry_span`) and
 * `relay-otel/src/{lib,logs}.rs` (`otel_to_sentry_log` and the value,
 * resource, and scope helpers).
 *
 * The port keeps Relay's output, which `test/commands/local/otlp.test.ts`
 * checks against Relay's own test snapshots, with two differences for
 * Local: Relay records invalid fields in `_meta`, which Local has no use for,
 * and gives a log without a valid trace ID a random one, which in Local
 * would make each such log a trace of its own; Local leaves it out instead.
 */

import { isUtf8 } from "node:buffer";
import type {
  AnyValue,
  InstrumentationScope,
  KeyValue,
} from "../../generated/otlp/opentelemetry/proto/common/v1/common.js";
import type { LogRecord } from "../../generated/otlp/opentelemetry/proto/logs/v1/logs.js";
import type { Resource } from "../../generated/otlp/opentelemetry/proto/resource/v1/resource.js";
import type {
  Span,
  Span_Link,
} from "../../generated/otlp/opentelemetry/proto/trace/v1/trace.js";

/** The parts of a `Resource` that the conversion reads. */
type OtlpResource = Pick<Resource, "attributes">;

/** The parts of an `InstrumentationScope` that the conversion reads. */
type OtlpScope = Pick<InstrumentationScope, "name" | "version" | "attributes">;

/** A typed Sentry attribute, as span v2 and log items carry them. */
export type SentryAttribute =
  | { type: "string"; value: string }
  | { type: "boolean"; value: boolean }
  // An `int64` beyond `Number.MAX_SAFE_INTEGER` keeps its digits as a string.
  | { type: "integer"; value: number | string }
  | { type: "double"; value: number }
  | { type: "array"; value: (string | boolean | number)[] };

/** Attributes by key. */
export type SentryAttributes = Record<string, SentryAttribute>;

/** A link from a span to another span. */
export type SentrySpanLink = {
  trace_id: string;
  span_id: string;
  sampled: boolean;
  attributes: SentryAttributes;
};

/** One span of a span v2 item. Timestamps are epoch seconds. */
export type SentrySpanV2 = {
  trace_id: string;
  parent_span_id?: string;
  span_id: string;
  name?: string;
  status: "ok" | "error";
  is_segment: boolean;
  start_timestamp: number;
  end_timestamp: number;
  links: SentrySpanLink[];
  attributes: SentryAttributes;
};

/** One log of a log item. `timestamp` is epoch seconds. */
export type SentryLog = {
  timestamp: number;
  trace_id?: string;
  span_id?: string;
  level: "trace" | "debug" | "info" | "warn" | "error" | "fatal";
  body: string;
  attributes: SentryAttributes;
};

/** OTLP `SpanKind` values. */
const SPAN_KIND_SERVER = 2;
const SPAN_KIND_CLIENT = 3;
const SPAN_KINDS: readonly (string | undefined)[] = [
  undefined,
  "internal",
  "server",
  "client",
  "producer",
  "consumer",
];

/** OTLP status codes `STATUS_CODE_UNSET` and `STATUS_CODE_OK`; any other is an error. */
const OK_STATUS_CODES = new Set([0, 1]);

function isErrorStatus(code: number | undefined): boolean {
  return code !== undefined && !OK_STATUS_CODES.has(code);
}

/** OTLP `SpanFlags` masks for the parent's `is_remote`. */
const FLAGS_HAS_IS_REMOTE = 0x100;
const FLAGS_IS_REMOTE = 0x200;

/** The W3C trace context sampled flag, in a link's `flags`. */
const W3C_SAMPLED = 0x1;

/** Distinct 56-bit values that OpenTelemetry's consistent sampling uses. */
const OTEL_MAX_ADJUSTED_COUNT = 2n ** 56n;

const LOWER_HEX_RE = /^[0-9a-f]{1,14}$/;

const utf8Decoder = new TextDecoder();

/** Bytes as UTF-8, or undefined when they are not, as Rust's `String::from_utf8(..).ok()`. */
function utf8(bytes: Uint8Array): string | undefined {
  return isUtf8(bytes) ? utf8Decoder.decode(bytes) : undefined;
}

/** Whether `flags` has every bit of `mask`. */
function hasFlag(flags: number, mask: number): boolean {
  // oxlint-disable-next-line no-bitwise -- OTLP and W3C trace flags are bit fields
  return (flags & mask) === mask;
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function isNil(bytes: Uint8Array): boolean {
  return bytes.every((byte) => byte === 0);
}

/** A span ID: 8 bytes, not all zero. */
function spanIdOf(bytes: Uint8Array): string | undefined {
  return bytes.length === 8 && !isNil(bytes) ? hex(bytes) : undefined;
}

/** A trace ID: 16 bytes, not all zero. */
function traceIdOf(bytes: Uint8Array): string | undefined {
  return bytes.length === 16 && !isNil(bytes) ? hex(bytes) : undefined;
}

/** A random trace ID, as Relay's `TraceId::random()` for spans without a valid one. */
function randomTraceId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

/**
 * Nanoseconds since the epoch as seconds, rounded to whole microseconds the
 * way Relay's `datetime_to_timestamp` does, so both produce the same double.
 */
function nanosToSeconds(nanos: bigint): number {
  const signed = BigInt.asIntN(64, nanos);
  let seconds = signed / 1_000_000_000n;
  let subsecond = signed % 1_000_000_000n;
  if (subsecond < 0n) {
    seconds -= 1n;
    subsecond += 1_000_000_000n;
  }
  return Number(seconds) + Math.round(Number(subsecond) / 1000) / 1_000_000;
}

/**
 * An `int64` as a number when a double holds it exactly, else its digits,
 * so values past 2^53 keep their precision.
 */
function int64(value: bigint): number | string {
  return value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER
    ? Number(value)
    : value.toString();
}

/**
 * A scalar of an array or key-value list; nested lists are dropped. Integers
 * stay `bigint`, doubles are numbers.
 */
function scalar(
  value: AnyValue | undefined,
): string | boolean | number | bigint | undefined {
  const inner = value?.value;
  switch (inner?.$case) {
    case "stringValue":
    case "boolValue":
    case "doubleValue":
    case "intValue":
      return inner.value;
    case "bytesValue":
      return utf8(inner.value);
    default:
      return;
  }
}

/**
 * A scalar as serde_json writes it: integers exactly, a whole double with
 * `.0`, so strings built from OTLP values match Relay's. Undefined for the
 * non-finite doubles that Relay leaves out.
 */
function jsonScalar(
  item: string | boolean | number | bigint,
): string | undefined {
  if (typeof item === "bigint") return item.toString();
  if (typeof item !== "number") return JSON.stringify(item);
  if (!Number.isFinite(item)) return;
  if (Number.isInteger(item) && Math.abs(item) < 1e16) return `${item}.0`;
  return JSON.stringify(item).replace("e+", "e");
}

/** Values as a JSON array, as Relay's `serde_json::to_string`. */
function jsonList(values: readonly AnyValue[]): string {
  const items: string[] = [];
  for (const value of values) {
    const item = scalar(value);
    if (item === undefined) continue;
    items.push(jsonScalar(item) ?? "null");
  }
  return `[${items.join(",")}]`;
}

/**
 * A key-value list as a JSON object string: `otel_kvlist_to_string`. Nested
 * lists and non-finite doubles are left out, as in Relay.
 */
function kvlistToString(values: readonly KeyValue[]): string {
  const entries = new Map<string, string>();
  for (const { key, value } of values) {
    const item = scalar(value);
    const json = item === undefined ? undefined : jsonScalar(item);
    // serde_json::Map keeps the last value of a repeated key, sorted by key.
    if (json !== undefined) entries.set(key, json);
  }
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${sorted.map(([key, item]) => `${JSON.stringify(key)}:${item}`).join(",")}}`;
}

/** An OTLP value as a Sentry attribute: `otel_value_to_attribute`. */
export function otelValueToAttribute(
  value: AnyValue | undefined,
): SentryAttribute | undefined {
  const inner = value?.value;
  switch (inner?.$case) {
    case "stringValue":
      return { type: "string", value: inner.value };
    case "boolValue":
      return { type: "boolean", value: inner.value };
    case "intValue":
      return { type: "integer", value: int64(inner.value) };
    case "doubleValue":
      return { type: "double", value: inner.value };
    case "bytesValue": {
      const text = utf8(inner.value);
      return text === undefined ? undefined : { type: "string", value: text };
    }
    case "arrayValue":
      return {
        type: "array",
        value: inner.value.values.flatMap((item) => {
          const element = scalar(item);
          if (element === undefined) return [];
          return [typeof element === "bigint" ? int64(element) : element];
        }),
      };
    case "kvlistValue":
      return { type: "string", value: kvlistToString(inner.value.values) };
    default:
      return;
  }
}

/** Copy `attributes` into `into` under `prefix`, as `otel_scope_into_attributes` does. */
function insertAttributes(
  into: SentryAttributes,
  attributes: readonly KeyValue[],
  prefix = "",
): void {
  for (const { key, value } of attributes) {
    const attribute = otelValueToAttribute(value);
    if (attribute) into[`${prefix}${key}`] = attribute;
  }
}

function insertString(
  into: SentryAttributes,
  key: string,
  value: string,
): void {
  into[key] = { type: "string", value };
}

/** Resource and scope attributes: `otel_scope_into_attributes`. */
function insertScope(
  into: SentryAttributes,
  resource: OtlpResource | undefined,
  scope: OtlpScope | undefined,
): void {
  insertAttributes(into, resource?.attributes ?? [], "resource.");
  insertAttributes(into, scope?.attributes ?? [], "instrumentation.");
  if (scope) {
    insertString(into, "instrumentation.name", scope.name);
    insertString(into, "instrumentation.version", scope.version);
  }
}

/** The resource's `telemetry.sdk.language` as a Sentry platform: `otel_resource_to_platform`. */
export function resourcePlatform(
  resource: OtlpResource | undefined,
): string | undefined {
  const language = resource?.attributes.find(
    ({ key }) => key === "telemetry.sdk.language",
  )?.value?.value;
  if (language?.$case !== "stringValue") return;
  switch (language.value) {
    case "dotnet":
      return "csharp";
    case "nodejs":
      return "node";
    case "js":
    case "webjs":
      return "javascript";
    default:
      return language.value;
  }
}

/**
 * The client sample rate in a W3C `tracestate`: OpenTelemetry's `ot=th:<hex>`
 * rejection threshold, as `(2^56 - threshold) / 2^56`.
 */
export function clientSampleRateFromTraceState(
  traceState: string,
): number | undefined {
  const ot = traceState
    .split(",")
    .map((member) => member.trim())
    .find((member) => member.startsWith("ot="))
    ?.slice(3);
  if (ot === undefined) return;
  const thresholds = ot.split(";").flatMap((entry) => {
    const separator = entry.indexOf(":");
    return separator >= 0 && entry.slice(0, separator) === "th"
      ? [entry.slice(separator + 1)]
      : [];
  });
  const [threshold] = thresholds;
  if (
    thresholds.length !== 1 ||
    threshold === undefined ||
    !LOWER_HEX_RE.test(threshold)
  ) {
    return;
  }
  // Pad the threshold to 14 hex digits on the right.
  const value = BigInt(`0x${threshold}`) * 16n ** BigInt(14 - threshold.length);
  return (
    Number(OTEL_MAX_ADJUSTED_COUNT - value) / Number(OTEL_MAX_ADJUSTED_COUNT)
  );
}

function convertLink(link: Span_Link): SentrySpanLink | undefined {
  const spanId = spanIdOf(link.spanId);
  // Relay keeps the link with an error in `_meta`; it has nothing to point at.
  if (!spanId) return;
  const attributes: SentryAttributes = {};
  insertAttributes(attributes, link.attributes);
  return {
    trace_id: traceIdOf(link.traceId) ?? randomTraceId(),
    span_id: spanId,
    sampled: hasFlag(link.flags, W3C_SAMPLED),
    attributes,
  };
}

/**
 * Convert one OTLP span: `otel_to_sentry_span`. A span without a valid span
 * ID returns undefined; Relay's schema validation drops it later.
 */
export function otelToSentrySpan(
  span: Span,
  resource: OtlpResource | undefined,
  scope: OtlpScope | undefined,
): SentrySpanV2 | undefined {
  const spanId = spanIdOf(span.spanId);
  if (!spanId) return;
  // An empty parent is a root; an invalid one is too, as Relay reads it.
  const parentSpanId = span.parentSpanId.length
    ? spanIdOf(span.parentSpanId)
    : undefined;

  const attributes: SentryAttributes = {};
  insertScope(attributes, resource, scope);
  insertString(attributes, "sentry.origin", "auto.otlp.spans");
  const platform = resourcePlatform(resource);
  if (platform !== undefined)
    insertString(attributes, "sentry.platform", platform);

  let name = span.name || undefined;
  for (const { key, value } of span.attributes) {
    if (value === undefined) continue;
    if (key.startsWith("db")) {
      name ??= "db";
    } else if (key === "http.method" || key === "http.request.method") {
      name ??=
        span.kind === SPAN_KIND_SERVER
          ? "http.server"
          : span.kind === SPAN_KIND_CLIENT
            ? "http.client"
            : "http";
    }
    const attribute = otelValueToAttribute(value);
    if (attribute) attributes[key] = attribute;
  }

  if (!attributes["sentry.client_sample_rate"]) {
    const sampleRate = clientSampleRateFromTraceState(span.traceState);
    if (sampleRate !== undefined) {
      attributes["sentry.client_sample_rate"] = {
        type: "double",
        value: sampleRate,
      };
    }
  }

  if (span.status) {
    insertString(attributes, "sentry.status.message", span.status.message);
  }

  const isRemote = hasFlag(span.flags, FLAGS_HAS_IS_REMOTE)
    ? hasFlag(span.flags, FLAGS_IS_REMOTE)
    : undefined;
  if (isRemote !== undefined) {
    attributes["sentry.is_remote"] = { type: "boolean", value: isRemote };
  }

  const kind = SPAN_KINDS[span.kind];
  if (kind) insertString(attributes, "sentry.kind", kind);

  // A remote span is a segment span, but not every segment span is remote.
  // A span is also a segment if it has no parent span (a root span).
  const isSegment = parentSpanId === undefined || isRemote === true;
  if (isSegment) {
    insertString(attributes, "sentry.segment.id", spanId);
    if (name !== undefined)
      insertString(attributes, "sentry.segment.name", name);
  }

  return {
    trace_id: traceIdOf(span.traceId) ?? randomTraceId(),
    ...(parentSpanId !== undefined && { parent_span_id: parentSpanId }),
    span_id: spanId,
    ...(name !== undefined && { name }),
    status: isErrorStatus(span.status?.code) ? "error" : "ok",
    is_segment: isSegment,
    start_timestamp: nanosToSeconds(span.startTimeUnixNano),
    end_timestamp: nanosToSeconds(span.endTimeUnixNano),
    links: span.links.flatMap((link) => convertLink(link) ?? []),
    attributes,
  };
}

/** OTLP severity number, else its text, as a Sentry log level: `map_severity_to_level`. */
export function severityToLevel(
  severityNumber: number,
  severityText: string,
): SentryLog["level"] {
  if (severityNumber >= 1 && severityNumber <= 4) return "trace";
  if (severityNumber >= 5 && severityNumber <= 8) return "debug";
  if (severityNumber >= 9 && severityNumber <= 12) return "info";
  if (severityNumber >= 13 && severityNumber <= 16) return "warn";
  if (severityNumber >= 17 && severityNumber <= 20) return "error";
  if (severityNumber >= 21 && severityNumber <= 24) return "fatal";
  switch (severityText.toLowerCase()) {
    case "trace":
      return "trace";
    case "debug":
      return "debug";
    case "warn":
    case "warning":
      return "warn";
    case "error":
      return "error";
    case "fatal":
      return "fatal";
    default:
      return "info";
  }
}

/** A log body as text: `otel_body_to_sentry_body`. */
export function bodyToString(body: AnyValue | undefined): string | undefined {
  const inner = body?.value;
  switch (inner?.$case) {
    case "stringValue":
      return inner.value;
    case "boolValue":
    case "doubleValue":
    case "intValue":
      return String(inner.value);
    case "bytesValue":
      return utf8(inner.value);
    case "kvlistValue":
      return kvlistToString(inner.value.values);
    case "arrayValue":
      return jsonList(inner.value.values);
    default:
      return;
  }
}

/** Unset (`0`) and out-of-range OTLP timestamps read as missing, as `nanos_to_utc`. */
function logNanos(nanos: bigint): bigint | undefined {
  return nanos > 0n && nanos <= BigInt.asUintN(63, -1n) ? nanos : undefined;
}

/** Convert one OTLP log record: `otel_to_sentry_log`. */
export function otelToSentryLog(
  log: LogRecord,
  resource: OtlpResource | undefined,
  scope: OtlpScope | undefined,
  now: () => number = Date.now,
): SentryLog {
  const nanos =
    logNanos(log.timeUnixNano) ?? logNanos(log.observedTimeUnixNano);
  const attributes: SentryAttributes = {};
  insertString(attributes, "sentry.origin", "auto.otlp.logs");
  if (log.eventName) insertString(attributes, "event.name", log.eventName);
  const platform = resourcePlatform(resource);
  if (platform !== undefined)
    insertString(attributes, "sentry.platform", platform);
  insertScope(attributes, resource, scope);
  insertAttributes(attributes, log.attributes);

  const traceId = traceIdOf(log.traceId);
  const spanId = log.spanId.length ? spanIdOf(log.spanId) : undefined;
  return {
    timestamp: nanos === undefined ? now() / 1000 : nanosToSeconds(nanos),
    ...(traceId !== undefined && { trace_id: traceId }),
    ...(spanId !== undefined && { span_id: spanId }),
    level: severityToLevel(log.severityNumber, log.severityText),
    // OTel makes the body optional, but Sentry logs require one.
    body: bodyToString(log.body) ?? "",
    attributes,
  };
}
