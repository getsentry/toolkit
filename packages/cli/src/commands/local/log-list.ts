/**
 * Logs of a Local session: every log of every log batch, with or without a
 * trace, which the Sentry API routes the daemon serves search
 * (`sentry-api.ts`).
 */

import { decodeUuidV7Timestamp } from "../../lib/hex-id.js";
import { stripAnsi } from "../../lib/formatters/strip-ansi.js";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import { record, text, traceId as traceIdOf } from "./payload-values.js";
import { type LocalAttributeValue, typedAttributes } from "./span-records.js";
import { parseEventTimestamp } from "./timestamp.js";

/** What a log says, and when. */
type LocalLog = {
  level?: string;
  body: string;
  /** Seconds since the epoch. */
  timestamp?: number;
};

/** One log with its attributes, for search. */
export type LocalLogRecord = LocalLog & {
  /** 32 hex digits, the same each time the log is read. SDKs send no log ID. */
  readonly id: string;
  readonly traceId: string | undefined;
  readonly spanId: string | undefined;
  /** Seconds since the epoch: `timestamp`, or when a log without one arrived. */
  readonly time: number;
  readonly severityNumber: number | undefined;
  /** Name of the run's process that sent it. */
  readonly process: string | undefined;
  readonly attributes: Readonly<Record<string, LocalAttributeValue>>;
};

function attributeValue(log: Record<string, unknown>, key: string): unknown {
  return record(record(log["attributes"])[key])["value"];
}

/** The entries of a `log` item, one per log. */
export function logEntries(
  payload: Record<string, unknown>,
): Record<string, unknown>[] {
  return Array.isArray(payload["items"]) ? payload["items"].map(record) : [];
}

/** One log of a log batch, with the trace and span it was written in. */
export function readLog(entry: Record<string, unknown>): {
  traceId: string | undefined;
  spanId: string | undefined;
  log: LocalLog;
} {
  const log: LocalLog = { body: stripAnsi(text(entry["body"]) ?? "") };
  const level = text(entry["level"]);
  if (level) log.level = level;
  const timestamp = parseEventTimestamp(entry["timestamp"]);
  if (timestamp !== undefined) log.timestamp = timestamp;
  return {
    traceId:
      traceIdOf(entry["trace_id"]) ??
      traceIdOf(attributeValue(entry, "sentry.trace.trace_id")),
    spanId:
      text(entry["span_id"]) ??
      text(attributeValue(entry, "sentry.trace.parent_span_id")),
    log,
  };
}

/**
 * ID of the log at `index` in an envelope: the envelope's UUIDv7 with its
 * last 32 bits, which are random, replaced by the index. It is marked as a
 * UUIDv8, because a UUIDv7 says when a log was written and this time is when
 * its batch arrived.
 */
function logId(envelopeId: string, index: number): string {
  const hex = envelopeId.replaceAll("-", "");
  return `${hex.slice(0, 12)}8${hex.slice(13, 24)}${index.toString(16).padStart(8, "0")}`;
}

/** Every log in `envelopes`, in arrival order. */
export function collectLogRecords(
  envelopes: readonly ParsedReceiverEnvelope[],
): LocalLogRecord[] {
  return envelopes.flatMap(({ envelope: [header, items], process }) => {
    const envelopeId = header.__spotlight_envelope_id;
    const arrived =
      (decodeUuidV7Timestamp(envelopeId)?.createdAt.getTime() ?? 0) / 1000;
    return items
      .filter(([item]) => item.type === "log")
      .flatMap(([, payload]) => logEntries(payload))
      .map((entry, index) => {
        const { traceId, spanId, log } = readLog(entry);
        const severityNumber = entry["severity_number"];
        return {
          ...log,
          id: logId(envelopeId, index),
          traceId,
          spanId,
          time: log.timestamp ?? arrived,
          severityNumber:
            typeof severityNumber === "number" ? severityNumber : undefined,
          process,
          attributes: typedAttributes(entry["attributes"]),
        };
      });
  });
}
