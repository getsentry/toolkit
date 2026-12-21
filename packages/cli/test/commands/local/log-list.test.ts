import { describe, expect, test } from "vitest";
import type { ParsedReceiverEnvelope } from "../../../src/commands/local/envelope.js";
import { listLogs } from "../../../src/commands/local/log-list.js";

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

describe("listLogs", () => {
  test("lists every log of every batch, with or without a trace", () => {
    const logs = listLogs([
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
    expect(logs).toEqual([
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

  test("orders the logs of several processes by time", () => {
    const logs = listLogs([
      logBatch({ timestamp: T0 + 2, body: "app 2" }, { body: "app untimed" }),
      logBatch({ timestamp: T0 + 1, body: "worker 1" }),
      logBatch({ timestamp: T0 + 3, body: "worker 3" }),
    ]);
    expect(logs.map(({ body }) => body)).toEqual([
      "worker 1",
      "app 2",
      "app untimed",
      "worker 3",
    ]);
  });

  test("reads a trace ID from the sentry.trace.trace_id attribute", () => {
    const [log] = listLogs([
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
