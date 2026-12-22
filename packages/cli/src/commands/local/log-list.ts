/**
 * Logs of a Local session for `local log list`: every log of every log
 * batch, with or without a trace, oldest first.
 */

import type { ParsedReceiverEnvelope } from "./envelope.js";
import { type LocalTraceLog, logEntries, readLog } from "./trace-tree.js";

/** One `local log list` entry. */
export type LocalLog = LocalTraceLog & {
  traceId?: string;
  spanId?: string;
  /** Name of the run's process that sent it. */
  process?: string;
};

/**
 * Every log in `envelopes`, oldest first. Batches from several processes
 * arrive out of order, so logs are sorted by their own time; a log without
 * one keeps its place after the timed logs before it.
 */
export function listLogs(
  envelopes: readonly ParsedReceiverEnvelope[],
): LocalLog[] {
  const logs: LocalLog[] = [];
  for (const { envelope, process } of envelopes) {
    for (const [header, payload] of envelope[1]) {
      if (header.type !== "log") continue;
      for (const entry of logEntries(payload)) {
        const { traceId, spanId, log } = readLog(entry);
        logs.push({
          ...log,
          ...(traceId && { traceId }),
          ...(spanId && { spanId }),
          ...(process && { process }),
        });
      }
    }
  }
  let last = Number.NEGATIVE_INFINITY;
  const keyed = logs.map((log, index) => {
    last = log.timestamp ?? last;
    return { log, time: last, index };
  });
  keyed.sort((a, b) => a.time - b.time || a.index - b.index);
  return keyed.map(({ log }) => log);
}
