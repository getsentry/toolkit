/**
 * The datasets the Local daemon's event search reads (`sentry-api.ts`): how
 * to collect their records from a session, and the value of each Sentry
 * field in a record.
 */

import type {
  SearchFieldTypes,
  SearchFieldValue,
} from "@sentry/toolkit-core/search-match";
import { LOCAL_EXAMPLE_FIELDS } from "../../lib/local-server.js";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import { collectEventRecords, type LocalEventRecord } from "./event-records.js";
import { collectLogRecords, type LocalLogRecord } from "./log-list.js";
import {
  collectSpanRecords,
  type LocalAttributeValue,
  type LocalSpanRecord,
} from "./span-records.js";

/** What search needs of a record in any dataset. */
export type SearchRecord = {
  readonly traceId?: string | undefined;
  readonly attributes: Readonly<Record<string, LocalAttributeValue>>;
};

/** How event search reads one dataset. */
export type SearchDataset<R extends SearchRecord> = {
  readonly collect: (
    envelopes: readonly ParsedReceiverEnvelope[],
    sessionId: string,
  ) => R[];
  readonly id: (record: R) => string;
  /** When it happened, in milliseconds since the epoch. */
  readonly time: (record: R) => number;
  /** Search value of a field: dates and durations in milliseconds. */
  readonly field: (record: R, project: string, key: string) => SearchFieldValue;
  /** Response value of a field: like `field`, with ISO dates. */
  readonly row: (
    record: R,
    project: string,
    key: string,
  ) => LocalAttributeValue | null;
  /** Fields that search values parse as, not as text. */
  readonly searchTypes: SearchFieldTypes;
  /**
   * Text fields that look ordered, such as a severity, but can't be
   * compared, each with a filter to use instead.
   */
  readonly listFilters?: Readonly<Record<string, string>>;
  /** Response types of the fields that are not strings. */
  readonly fieldTypes: Readonly<Record<string, string>>;
  /** Fields to name when a request asks for ones that are not served. */
  readonly exampleFields: readonly string[];
};

/** Deprecated search names some SDKs still send, mapped to their attribute. */
const ATTRIBUTE_ALIASES: Readonly<Record<string, string>> = {
  "http.method": "http.request.method",
  "http.status_code": "http.response.status_code",
  environment: "sentry.environment",
  release: "sentry.release",
};

function attributeField({ attributes }: SearchRecord, key: string) {
  return attributes[key] ?? attributes[ATTRIBUTE_ALIASES[key] ?? ""];
}

/** Keys whose values are numbers in any record, so comparisons parse on them. */
export function numericKeys(records: readonly SearchRecord[]): Set<string> {
  const keys = new Set<string>();
  for (const { attributes } of records) {
    for (const [key, value] of Object.entries(attributes)) {
      if (typeof value === "number") keys.add(key);
    }
  }
  for (const [alias, attribute] of Object.entries(ATTRIBUTE_ALIASES)) {
    if (keys.has(attribute)) keys.add(alias);
  }
  return keys;
}

/** Search value of a span record's field: dates and durations in milliseconds. */
export function spanField(
  span: LocalSpanRecord,
  project: string,
  key: string,
): SearchFieldValue {
  switch (key) {
    case "id":
    case "span_id":
      return span.spanId;
    case "trace":
    case "trace_id":
      return span.traceId;
    case "parent_span":
      return span.parentSpanId;
    case "span.op":
      return span.op;
    case "description":
    case "span.description":
    case "span.name":
    case "message":
      return span.description;
    case "transaction":
      return span.transaction;
    case "span.status":
      return span.status;
    case "is_transaction":
      return span.isTransaction;
    case "span.duration":
      return span.end === undefined
        ? undefined
        : (span.end - span.start) * 1000;
    case "timestamp":
      return span.start * 1000;
    case "project":
      return project;
    case "platform":
      return span.platform;
    case "sdk.name":
      return span.sdkName;
    case "process":
      return span.process;
    default:
      return attributeField(span, key);
  }
}

/**
 * Values of fields Sentry always sets on a span, for a span that has none:
 * an unnamed span, or one the SDK sent without an end.
 */
const ROW_DEFAULTS: Record<string, LocalAttributeValue> = {
  transaction: "",
  "span.duration": 0,
};

/** Response value of a field: like {@link spanField}, with ISO dates. */
function spanRow(
  span: LocalSpanRecord,
  project: string,
  key: string,
): LocalAttributeValue | null {
  if (key === "timestamp") {
    return new Date(span.start * 1000).toISOString();
  }
  return spanField(span, project, key) ?? ROW_DEFAULTS[key] ?? null;
}

/** The `dataset=spans` search. */
export const SPANS: SearchDataset<LocalSpanRecord> = {
  collect: collectSpanRecords,
  id: (span) => span.spanId,
  time: (span) => span.start * 1000,
  field: spanField,
  row: spanRow,
  searchTypes: {
    boolean: ["is_transaction"],
    duration: ["span.duration"],
    date: ["timestamp"],
  },
  fieldTypes: {
    "span.duration": "duration",
    timestamp: "date",
    is_transaction: "boolean",
  },
  exampleFields: LOCAL_EXAMPLE_FIELDS.spans,
};

/** Search value of a log record's field: dates in milliseconds. */
function logField(
  log: LocalLogRecord,
  project: string,
  key: string,
): SearchFieldValue {
  switch (key) {
    case "id":
    case "sentry.item_id":
      return log.id;
    case "trace":
    case "trace_id":
      return log.traceId;
    case "span_id":
      return log.spanId;
    case "message":
      return log.body;
    case "severity":
      return log.level ?? "info";
    case "severity_number":
      return log.severityNumber;
    case "timestamp":
      return log.time * 1000;
    case "timestamp_precise":
      return Math.round(log.time * 1e9);
    case "project":
      return project;
    case "process":
      return log.process;
    case "sdk.name":
    case "sdk.version":
      return log.attributes[`sentry.${key}`];
    case "code.line.number":
      // Sentry's log schema has it as text, and SDKs send a number.
      return log.attributes[key] === undefined
        ? undefined
        : String(log.attributes[key]);
    default:
      return attributeField(log, key);
  }
}

/** The `dataset=logs` search. */
export const LOGS: SearchDataset<LocalLogRecord> = {
  collect: collectLogRecords,
  id: (log) => log.id,
  time: (log) => log.time * 1000,
  field: logField,
  row: (log, project, key) =>
    key === "timestamp"
      ? new Date(log.time * 1000).toISOString()
      : (logField(log, project, key) ?? null),
  searchTypes: {
    numeric: ["timestamp_precise", "severity_number"],
    date: ["timestamp"],
  },
  listFilters: { severity: "severity:[warn,error,fatal]" },
  fieldTypes: {
    timestamp: "date",
    timestamp_precise: "number",
    severity_number: "number",
  },
  exampleFields: LOCAL_EXAMPLE_FIELDS.logs,
};

/** Search value of an error's field: dates in milliseconds. */
function errorField(
  event: LocalEventRecord,
  project: string,
  key: string,
): SearchFieldValue {
  switch (key) {
    case "id":
      return event.id;
    case "title":
      return event.title;
    case "message":
      // Free text searches this; an exception has no message of its own.
      return event.message ?? event.title;
    case "level":
      return event.level;
    case "event.type":
      return event.type;
    case "error.type":
      return event.errorType;
    case "error.value":
      return event.errorValue;
    case "timestamp":
      return event.time * 1000;
    case "trace":
      return event.traceId;
    case "trace.span":
      return event.spanId;
    case "transaction":
    case "culprit":
      return event.transaction;
    case "project":
    case "project.name":
      return project;
    case "platform":
      return event.platform;
    case "sdk.name":
      return event.sdkName;
    case "process":
      return event.process;
    default:
      return event.attributes[key];
  }
}

/** The `dataset=errors` search: errors and messages, not transactions. */
export const ERRORS: SearchDataset<LocalEventRecord> = {
  collect: (envelopes) =>
    collectEventRecords(envelopes).filter(({ type }) => type !== "transaction"),
  id: (event) => event.id,
  time: (event) => event.time * 1000,
  field: errorField,
  row: (event, project, key) =>
    key === "timestamp"
      ? new Date(event.time * 1000).toISOString()
      : (errorField(event, project, key) ?? null),
  searchTypes: { date: ["timestamp"] },
  listFilters: { level: "level:[warning,error,fatal]" },
  fieldTypes: { timestamp: "date" },
  exampleFields: LOCAL_EXAMPLE_FIELDS.errors,
};
