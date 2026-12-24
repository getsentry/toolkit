import { describe, expect, test } from "vitest";
import type { ParsedReceiverEnvelope } from "../../../src/commands/local/envelope.js";
import { collectLogRecords } from "../../../src/commands/local/log-list.js";

const TRACE_ID = "aaaaaaaa000000000000000000000001";
const T0 = 1_700_000_000;

function logBatch(...items: Record<string, unknown>[]): ParsedReceiverEnvelope {
  return {
    envelope: [
      { __spotlight_envelope_id: "env" },
      [[{ type: "log", item_count: items.length }, { items }]],
    ],
  };
}

describe("collectLogRecords", () => {
  test("lists every log of every batch, with or without a trace", () => {
    const logs = collectLogRecords([
      logBatch(
        { timestamp: T0, level: "info", body: "\u001b[32mstarted\u001b[0m" },
        {
          timestamp: T0 + 1,
          level: "error",
          body: "lookup failed",
          trace_id: TRACE_ID,
          span_id: "span1",
        },
      ),
      {
        envelope: [
          { __spotlight_envelope_id: "env" },
          [[{ type: "event" }, { message: "not a log" }]],
        ],
      },
    ]);
    expect(logs).toMatchObject([
      { timestamp: T0, level: "info", body: "started" },
      {
        timestamp: T0 + 1,
        level: "error",
        body: "lookup failed",
        traceId: TRACE_ID,
        spanId: "span1",
      },
    ]);
  });

  test("reads a trace ID from the sentry.trace.trace_id attribute", () => {
    const [log] = collectLogRecords([
      logBatch({
        timestamp: T0,
        body: "from attributes",
        attributes: {
          "sentry.trace.trace_id": { type: "string", value: TRACE_ID },
        },
      }),
    ]);
    expect(log?.traceId).toBe(TRACE_ID);
  });
});
