import { describe, expect, test } from "vitest";
import type { ParsedReceiverEnvelope } from "../../../src/commands/local/envelope.js";
import {
  findTrace,
  type LocalTraceSpan,
  listTraces,
} from "../../../src/commands/local/trace-tree.js";

const TRACE_ID = "aaaaaaaa000000000000000000000001";
const T0 = 1_700_000_000;

function envelope(
  ...items: [Record<string, unknown>, Record<string, unknown>][]
): ParsedReceiverEnvelope {
  return { envelope: [{ __spotlight_envelope_id: "env" }, items] };
}

/** An app request that calls a daemon, whose `git fetch` fails, in two processes. */
const appTransaction = envelope([
  { type: "transaction" },
  {
    type: "transaction",
    event_id: "e1",
    transaction: "POST /v1/threads",
    platform: "node",
    start_timestamp: T0,
    timestamp: T0 + 6.2,
    contexts: {
      trace: { trace_id: TRACE_ID, span_id: "app0", op: "http.server" },
    },
    spans: [
      {
        span_id: "app1",
        parent_span_id: "app0",
        op: "http.client",
        description: "POST daemon/start",
        start_timestamp: T0 + 0.005,
        timestamp: T0 + 6.07,
      },
    ],
  },
]);

const daemonSpans = envelope([
  { type: "span" },
  {
    items: [
      {
        trace_id: TRACE_ID,
        span_id: "d0",
        parent_span_id: "app1",
        is_segment: true,
        name: "daemon: start",
        start_timestamp: T0 + 0.006,
        end_timestamp: T0 + 6.06,
        status: "ok",
        attributes: { "sentry.op": { type: "string", value: "function" } },
      },
      {
        trace_id: TRACE_ID,
        span_id: "d1",
        parent_span_id: "d0",
        name: "git fetch",
        start_timestamp: T0 + 0.013,
        end_timestamp: T0 + 6.03,
        status: "error",
      },
    ],
  },
]);

const gitError = envelope([
  { type: "event" },
  {
    event_id: "err1",
    level: "error",
    timestamp: T0 + 6.03,
    exception: { values: [{ type: "GitError", value: "exit code 128" }] },
    contexts: { trace: { trace_id: TRACE_ID, span_id: "d1" } },
  },
]);

const logs = envelope([
  { type: "log" },
  {
    items: [
      {
        timestamp: T0 + 6.04,
        level: "warn",
        body: "using stale refs",
        trace_id: TRACE_ID,
        attributes: {
          "sentry.trace.parent_span_id": { value: "d0", type: "string" },
        },
      },
      {
        timestamp: T0 + 7,
        level: "info",
        body: "no span",
        trace_id: TRACE_ID,
      },
    ],
  },
]);

const session = [appTransaction, daemonSpans, gitError, logs];

/** `op — description` of each span, indented by depth. */
function outline(spans: LocalTraceSpan[], depth = 0): string[] {
  return spans.flatMap((span) => [
    `${"  ".repeat(depth)}${span.op} — ${span.description}`,
    ...outline(span.children, depth + 1),
  ]);
}

describe("Local traces", () => {
  test("join the spans of every process into one tree", () => {
    const found = findTrace(session, TRACE_ID);
    if (!(found && "view" in found)) throw new Error("trace not found");
    expect(outline(found.view.spans)).toEqual([
      "http.server — POST /v1/threads",
      "  http.client — POST daemon/start",
      "    function — daemon: start",
      "      undefined — git fetch",
    ]);
  });

  test("put errors and logs under their spans, and the rest on the trace", () => {
    const found = findTrace(session, TRACE_ID);
    if (!(found && "view" in found)) throw new Error("trace not found");
    const daemon = found.view.spans[0]?.children[0]?.children[0];
    expect(daemon?.logs).toEqual([
      { body: "using stale refs", level: "warn", timestamp: T0 + 6.04 },
    ]);
    expect(daemon?.children[0]?.errors).toEqual([
      {
        eventId: "err1",
        level: "error",
        title: "GitError: exit code 128",
        timestamp: T0 + 6.03,
      },
    ]);
    expect(found.view.logs).toEqual([
      { body: "no span", level: "info", timestamp: T0 + 7 },
    ]);
  });

  test("summarize each trace with its failures", () => {
    expect(listTraces(session)).toEqual([
      {
        traceId: TRACE_ID,
        root: "POST /v1/threads",
        rootOp: "http.server",
        startTimestamp: T0,
        durationMs: 6200,
        spanCount: 4,
        failedSpanCount: 1,
        errorCount: 1,
        logCount: 2,
      },
    ]);
  });

  test("do not count cancelled or unknown spans as failed", () => {
    const spans = envelope([
      { type: "span" },
      {
        items: ["ok", "cancelled", "unknown", "unset", "deadline_exceeded"].map(
          (status, index) => ({
            trace_id: TRACE_ID,
            span_id: `s${index}`,
            name: status,
            start_timestamp: T0,
            end_timestamp: T0 + 1,
            status,
          }),
        ),
      },
    ]);
    expect(listTraces([spans])[0]?.failedSpanCount).toBe(1);
  });

  test("open a trace by a prefix, and list every trace an ambiguous prefix matches", () => {
    const other = "aaaaaaaab0000000000000000000000f";
    const second = envelope([
      { type: "event" },
      {
        event_id: "err2",
        message: "boom",
        contexts: { trace: { trace_id: other, span_id: "x" } },
      },
    ]);
    expect(findTrace([...session, second], "aaaaaaaa")).toEqual({
      matches: [TRACE_ID, other],
    });
    const found = findTrace([...session, second], "AAAAAAAAB");
    expect(found && "view" in found && found.view.root).toBe("boom");
    expect(findTrace(session, "bbbbbbbb")).toBeUndefined();
  });

  test("show spans whose parents form a loop once, as a root", () => {
    const loop = envelope([
      { type: "span" },
      {
        items: [
          { trace_id: TRACE_ID, span_id: "a", parent_span_id: "b", name: "a" },
          { trace_id: TRACE_ID, span_id: "b", parent_span_id: "a", name: "b" },
        ],
      },
    ]);
    const found = findTrace([loop], TRACE_ID);
    if (!(found && "view" in found)) throw new Error("trace not found");
    expect(outline(found.view.spans)).toEqual([
      "undefined — a",
      "  undefined — b",
    ]);
    expect(() => JSON.stringify(found.view)).not.toThrow();
  });
});

test("a span shows as the SDK sent it, not as OTLP did, in either order", () => {
  const sdk = appTransaction;
  const otlp = envelope([
    { type: "span", otlp: true },
    {
      items: [
        { span_id: "app0", name: "POST", status: "error" },
        { span_id: "app1", parent_span_id: "app0", name: "POST" },
        { span_id: "otlp0", parent_span_id: "app1", name: "cache.get" },
      ].map((span) => ({
        trace_id: TRACE_ID,
        start_timestamp: T0 + 0.005,
        end_timestamp: T0 + 6,
        ...span,
      })),
    },
  ]);
  const sdkLast = findTrace([otlp, sdk], TRACE_ID);
  expect(findTrace([sdk, otlp], TRACE_ID)).toEqual(sdkLast);
  const shown = JSON.stringify(sdkLast);
  for (const name of ["POST /v1/threads", "POST daemon/start", "cache.get"])
    expect(shown).toContain(`"description":"${name}"`);
  expect(shown).not.toContain('"description":"POST"');
});
