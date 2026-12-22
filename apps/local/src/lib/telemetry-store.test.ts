import { describe, expect, test } from "vitest";
import { sessionsAggregateEnvelope } from "../test-fixtures/sentry-python.ts";
import { decodeEnvelope, type LocalFeedItem } from "./spotlight.ts";
import { workspaceForItem } from "./workspace.ts";
import { createLocalTelemetryStore } from "./telemetry-store.ts";

function item(overrides: Partial<LocalFeedItem>): LocalFeedItem {
  return {
    id: "event-1:0",
    type: "transaction",
    text: "{}",
    payload: {},
    metadata: { title: "GET /checkout" },
    ...overrides,
  };
}

describe("LocalTelemetryStore", () => {
  test("retains every decoded item in the retained envelopes and grows without clearing", () => {
    const store = createLocalTelemetryStore({ limit: 2 });
    const raw = (id: string) => item({ id, type: "envelope" });
    store.recordEnvelope(raw("one"), [
      item({ id: "one:0" }),
      item({ id: "one:1" }),
      item({ id: "one:2" }),
    ]);
    store.recordEnvelope(raw("two"), [item({ id: "two:0" })]);
    expect(store.getSnapshot().items).toHaveLength(4);
    store.setLimit(3);
    expect(store.getSnapshot().items).toHaveLength(4);
    store.recordEnvelope(raw("three"), [item({ id: "three:0" })]);
    expect(store.getSnapshot().envelopes).toHaveLength(3);
    store.recordEnvelope(raw("four"), [item({ id: "four:0" })]);
    expect(store.getSnapshot().items.map((entry) => entry.id)).toEqual([
      "two:0",
      "three:0",
      "four:0",
    ]);
  });

  test.each([{ order: ["sdk", "otlp"] }, { order: ["otlp", "sdk"] }])(
    "shows a span sent by $order once, as the SDK sent it",
    ({ order }) => {
      const span = (spanId: string, name: string) => ({
        trace_id: "8b5b388703a3f3e348332f818621c19b",
        span_id: spanId,
        name,
        start_timestamp: 1,
        end_timestamp: 2,
      });
      const items: Record<string, unknown[]> = {
        sdk: [
          { type: "span" },
          { version: 2, items: [span("38168a8520b573c4", "GET /users")] },
        ],
        otlp: [
          { type: "span", otlp: true },
          {
            version: 2,
            items: [
              span("38168a8520b573c4", "GET"),
              span("7921347ed49628ca", "cache.get"),
            ],
          },
        ],
      };
      const store = createLocalTelemetryStore();
      for (const id of order)
        store.recordEnvelope(
          item({ id, type: "envelope" }),
          decodeEnvelope(JSON.stringify([{}, [items[id]]]), id),
        );
      const { envelopes, traces } = store.getSnapshot();
      expect(traces).toHaveLength(2);
      expect(traces.map((entry) => entry.metadata?.title)).toEqual(
        expect.arrayContaining(["GET /users", "cache.get"]),
      );
      expect(envelopes).toHaveLength(2);
    },
  );

  test("indexes a bounded session by its observability view", () => {
    const store = createLocalTelemetryStore({ limit: 3 });

    const entries = [
      item({ id: "transaction:0", type: "transaction" }),
      item({
        id: "error:0",
        type: "event",
        metadata: { title: "Checkout failed", level: "error" },
      }),
      item({
        id: "log:0",
        type: "log",
        metadata: { title: "Payment declined", level: "error" },
      }),
      item({ id: "feedback:0", type: "user_report" }),
    ];
    for (const entry of entries)
      store.recordEnvelope(
        item({ id: `envelope-${entry.id}`, type: "envelope" }),
        [entry],
      );

    const snapshot = store.getSnapshot();
    expect(snapshot.items.map((entry) => entry.id)).toEqual([
      "error:0",
      "log:0",
      "feedback:0",
    ]);
    expect(snapshot.errors.map((entry) => entry.id)).toEqual(["error:0"]);
    expect(snapshot.logs.map((entry) => entry.id)).toEqual(["log:0"]);
    expect(snapshot.feedback.map((entry) => entry.id)).toEqual(["feedback:0"]);
    expect(snapshot.traces).toEqual([]);
  });

  test("deduplicates replayed envelopes and clears derived indexes", () => {
    const store = createLocalTelemetryStore();
    const transaction = item({ id: "transaction:0", type: "transaction" });

    const envelope = item({ id: "envelope-1", type: "envelope" });
    store.recordEnvelope(envelope, [transaction]);
    store.recordEnvelope(envelope, [transaction]);
    expect(store.getSnapshot().items).toHaveLength(1);
    expect(store.getSnapshot().traces).toEqual([transaction]);

    store.clear();
    expect(store.getSnapshot()).toMatchObject({
      items: [],
      errors: [],
      traces: [],
      logs: [],
      feedback: [],
      envelopes: [],
      attachments: [],
      profiles: [],
      sdks: [],
      ai: [],
    });
  });

  test("retains raw envelopes separately from decoded feed items", () => {
    const store = createLocalTelemetryStore();
    const envelope = item({
      id: "envelope-1",
      type: "envelope",
      text: "[{}, []]",
    });

    store.recordEnvelope(envelope);

    expect(store.getSnapshot().items).toEqual([]);
    expect(store.getSnapshot().envelopes).toEqual([envelope]);
  });

  test("lists server SDK sessions aggregates as SDK reports", () => {
    const store = createLocalTelemetryStore();
    const decoded = decodeEnvelope(sessionsAggregateEnvelope, "sessions");
    store.recordEnvelope(item({ id: "sessions", type: "envelope" }), decoded);
    expect(store.getSnapshot().sdks).toEqual(decoded);
    expect(workspaceForItem(decoded[0]!)).toBe("sdks");
  });
});
