/**
 * Spans that a Sentry SDK and an OTLP exporter both sent. The shapes are
 * those of `@sentry/node` 10 with an `OTLPTraceExporter` on its tracer
 * provider: a request's transaction with one child, and a batch with the same
 * two spans, named by OpenTelemetry, and one span only OTLP sent.
 */

import { describe, expect, test } from "vitest";
import { createLocalControlPlane } from "../../../src/commands/local/control-plane.js";
import {
  createOtlpCopyTracker,
  withoutOtlpCopies,
} from "../../../src/commands/local/otlp-copies.js";

const TRACE = "8b5b388703a3f3e348332f818621c19b";
const ROOT = "38168a8520b573c4";
const CHILD = "f6737d3c8ebdf331";
const OTLP_ONLY = "7921347ed49628ca";
const ORIGIN = "http://127.0.0.1:8969";

const transaction = {
  type: "transaction",
  event_id: "93debfd7251146c4aa5342121a94a493",
  transaction: "GET /users (SDK)",
  start_timestamp: 1_700_000_000,
  timestamp: 1_700_000_001,
  contexts: { trace: { trace_id: TRACE, span_id: ROOT, op: "http.server" } },
  spans: [
    {
      trace_id: TRACE,
      span_id: CHILD,
      parent_span_id: ROOT,
      description: "SELECT users (SDK)",
      start_timestamp: 1_700_000_000,
      timestamp: 1_700_000_001,
    },
  ],
};

const otlpSpan = (spanId: string, name: string, parentSpanId?: string) => ({
  traceId: TRACE,
  spanId,
  parentSpanId,
  name,
  startTimeUnixNano: "1700000000000000000",
  endTimeUnixNano: "1700000001000000000",
  // The SDK's own origin, which its tracer puts on the spans it exports.
  attributes: [
    { key: "sentry.origin", value: { stringValue: "auto.http.otel.http" } },
  ],
});

const otlpBatch = (...spans: ReturnType<typeof otlpSpan>[]) =>
  JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] });

/** A daemon session, with what `send` posts to it in order. */
async function session(send: ("sdk" | "otlp")[], otlpBody: string) {
  const { app, sessionStore } = createLocalControlPlane({
    controlToken: "token",
  });
  const { id } = sessionStore.create({ label: "web", cwd: "/work" });
  const url = `${ORIGIN}/stream/${id}`;
  for (const sender of send) {
    const [path, contentType, body] =
      sender === "sdk"
        ? [
            url,
            "application/x-sentry-envelope",
            `{}\n{"type":"transaction"}\n${JSON.stringify(transaction)}\n`,
          ]
        : [`${url}/v1/traces`, "application/json", otlpBody];
    // oxlint-disable-next-line no-await-in-loop -- arrival order matters
    const response = await app.request(path, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body,
    });
    expect(response.status).toBe(200);
  }
  return async (path: string): Promise<any> => {
    const response = await app.request(`${ORIGIN}${path.replace("ID", id)}`, {
      headers: { Authorization: "Bearer token" },
    });
    expect(response.status).toBe(200);
    return await response.json();
  };
}

const SHARED = [otlpSpan(ROOT, "GET"), otlpSpan(CHILD, "SELECT", ROOT)];
const EVENTS =
  "/api/0/organizations/@local/events/?dataset=spans&field=id&field=description&sort=id";

describe.each([
  { order: ["sdk", "otlp"] as const },
  { order: ["otlp", "sdk"] as const },
])("spans sent by $order", ({ order }) => {
  test("show once, as the SDK sent them, next to spans only OTLP sent", async () => {
    const get = await session(
      [...order],
      otlpBatch(...SHARED, otlpSpan(OTLP_ONLY, "cache.get", CHILD)),
    );

    expect((await get(EVENTS)).data).toEqual([
      { id: ROOT, description: "GET /users (SDK)" },
      { id: OTLP_ONLY, description: "cache.get" },
      { id: CHILD, description: "SELECT users (SDK)" },
    ]);

    const { traces } = await get("/_local/v1/sessions/ID/traces");
    expect(traces).toMatchObject([{ root: "GET /users (SDK)", spanCount: 3 }]);
    const view = await get(`/_local/v1/sessions/ID/traces/${TRACE}`);
    expect(view.spans).toMatchObject([
      {
        description: "GET /users (SDK)",
        children: [
          {
            description: "SELECT users (SDK)",
            children: [{ description: "cache.get", children: [] }],
          },
        ],
      },
    ]);

    const { events } = await get("/_local/v1/sessions/ID/events");
    expect(
      events
        .map(({ type, title }: { type: string; title: string }) => [
          type,
          title,
        ])
        .sort(),
    ).toEqual([
      ["span", "cache.get"],
      ["transaction", "GET /users (SDK)"],
    ]);
  });

  test("a batch of only copies is not an event, but its envelope stays", async () => {
    const get = await session([...order], otlpBatch(...SHARED));
    const { events } = await get("/_local/v1/sessions/ID/events");
    expect(events).toMatchObject([{ type: "transaction" }]);
    const list = await get("/_local/v1/sessions/ID/envelopes");
    expect(list.envelopes).toHaveLength(2);
  });
});

test("OTLP spans show when no SDK sent them, or only in another trace", async () => {
  const other = { ...otlpSpan(ROOT, "GET"), traceId: "a".repeat(32) };
  const get = await session(["sdk", "otlp"], otlpBatch(other));
  const { traces } = await get("/_local/v1/sessions/ID/traces");
  expect(traces).toHaveLength(2);
});

const item = (otlp: boolean, ...ids: string[]) =>
  [
    { type: "span", ...(otlp && { otlp }) },
    { items: ids.map((id) => ({ trace_id: TRACE, span_id: id })) },
  ] as [{ type: string }, Record<string, unknown>];

test("streamed SDK spans count too, and two SDK copies both stay", () => {
  const entries = [
    { envelope: [{}, [item(true, ROOT)]] },
    { envelope: [{}, [item(false, ROOT)]] },
    { envelope: [{}, [item(false, ROOT)]] },
  ] as { envelope: [Record<string, unknown>, ReturnType<typeof item>[]] }[];
  expect(withoutOtlpCopies(entries)).toEqual(entries.slice(1));
});

test("a tail leaves out copies of spans it already printed", () => {
  const tail = createOtlpCopyTracker();
  expect(tail([{}, [item(true, OTLP_ONLY)]])).toBeDefined();
  expect(tail([{}, [item(false, ROOT, CHILD)]])).toBeDefined();
  expect(tail([{}, [item(true, ROOT, CHILD)]])).toBeUndefined();
  expect(tail([{}, [item(true, ROOT, OTLP_ONLY)]])).toEqual([
    {},
    [item(true, OTLP_ONLY)],
  ]);
});
