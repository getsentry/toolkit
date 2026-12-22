/**
 * Logs of a Local session: every log of every log batch, with or without a
 * trace. `local log list` lists them, and the Sentry API routes the daemon
 * serves search them (`sentry-api.ts`).
 */

import { decodeUuidV7Timestamp } from "../../lib/hex-id.js";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import {
  type LocalAttributeValue,
  processAttributes,
  typedAttributes,
} from "./span-records.js";
import { type LocalTraceLog, logEntries, readLog } from "./trace-tree.js";

/** One `local log list` entry. */
export type LocalLog = LocalTraceLog & {
  traceId?: string;
  spanId?: string;
  /** Name of the run's process that sent it. */
  process?: string;
};

/** One log with its attributes, for search. */
export type LocalLogRecord = LocalTraceLog & {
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
          attributes: {
            ...processAttributes(process),
            ...typedAttributes(entry["attributes"]),
          },
        };
      });
  });
}

/**
 * Every log in `envelopes`, oldest first. Batches from several processes
 * arrive out of order, so logs are sorted by their own time; a log without
 * one keeps its place after the timed logs before it.
 */
export function listLogs(
  envelopes: readonly ParsedReceiverEnvelope[],
): LocalLog[] {
  const logs = collectLogRecords(envelopes).map(
    ({ level, body, timestamp, traceId, spanId, process }): LocalLog => ({
      body,
      ...(level && { level }),
      ...(timestamp !== undefined && { timestamp }),
      ...(traceId && { traceId }),
      ...(spanId && { spanId }),
      ...(process && { process }),
    }),
  );
  let last = Number.NEGATIVE_INFINITY;
  const keyed = logs.map((log, index) => {
    last = log.timestamp ?? last;
    return { log, time: last, index };
  });
  keyed.sort((a, b) => a.time - b.time || a.index - b.index);
  return keyed.map(({ log }) => log);
}
