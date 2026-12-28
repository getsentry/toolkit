import { describe, expect, test } from "vitest";
import {
  createTraceLinkTracker,
  type TraceLinkEnvelope,
} from "../../../src/commands/local/trace-links.js";

const traceId = "4c79f60c11214eb38604f4ae0781bfb2";
const pageloadId = "a39103452fcf4abc";
const fetchId = "b2c3d4e5f6a7b8c9";
const serverId = "c3d4e5f6a7b8c9d0";

/** A browser pageload transaction whose `fetch` span calls the API. */
function browserTransaction(): TraceLinkEnvelope {
  return [
    { sdk: { name: "sentry.javascript.react" } },
    [
      [
        { type: "transaction" },
        {
          transaction: "/checkout",
          contexts: {
            trace: { trace_id: traceId, span_id: pageloadId, op: "pageload" },
          },
          spans: [
            {
              trace_id: traceId,
              span_id: fetchId,
              parent_span_id: pageloadId,
              op: "http.client",
              description: "GET http://localhost:8000/api/cart",
            },
          ],
        },
      ],
    ],
  ];
}

/** An API request transaction that continues the browser's `fetch`. */
function serverTransaction(parentSpanId = fetchId): TraceLinkEnvelope {
  return [
    { sdk: { name: "sentry.python" } },
    [
      [
        { type: "transaction" },
        {
          transaction: "GET /api/cart",
          contexts: {
            trace: {
              trace_id: traceId,
              span_id: serverId,
              parent_span_id: parentSpanId,
              op: "http.server",
            },
          },
          spans: [],
        },
      ],
    ],
  ];
}

const expectedLink = {
  traceId,
  parent: {
    spanId: fetchId,
    name: "GET http://localhost:8000/api/cart",
    sdk: "sentry.javascript.react",
  },
  child: { spanId: serverId, name: "GET /api/cart", sdk: "sentry.python" },
};

/** An envelope as the receiver stamped it at `ms`, with its uuidv7 ID. */
function receivedAtMs(
  [header, items]: TraceLinkEnvelope,
  ms: number,
): TraceLinkEnvelope {
  const hex = ms.toString(16).padStart(12, "0");
  const id = `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
  return [{ ...header, __spotlight_envelope_id: id }, items];
}

describe("trace links", () => {
  test("links a server transaction to the browser span that called it", () => {
    const tracker = createTraceLinkTracker();
    expect(tracker.add(browserTransaction())).toBeUndefined();
    expect(tracker.add(serverTransaction())).toEqual(expectedLink);
  });

  test("links them when the child arrives before its parent", () => {
    const tracker = createTraceLinkTracker();
    expect(tracker.add(serverTransaction())).toBeUndefined();
    expect(tracker.orphanCount()).toBe(1);
    expect(tracker.add(browserTransaction())).toEqual(expectedLink);
  });

  test("does not link spans of one transaction, or traces that never meet", () => {
    const tracker = createTraceLinkTracker();
    tracker.add(browserTransaction());
    tracker.add(serverTransaction("ffffffffffffffff"));
    expect(tracker.traceCount()).toBe(1);
    expect(tracker.orphanCount()).toBe(1);
  });

  test("links a streamed segment span to a parent in another SDK's batch", () => {
    const tracker = createTraceLinkTracker();
    tracker.add(browserTransaction());
    const link = tracker.add([
      { sdk: { name: "sentry.javascript.node" } },
      [
        [
          { type: "span" },
          {
            items: [
              {
                trace_id: traceId,
                span_id: "d4e5f6a7b8c9d0e1",
                parent_span_id: serverId,
                name: "SELECT cart",
                is_segment: false,
                attributes: {
                  "sentry.segment.id": { type: "string", value: serverId },
                },
              },
              {
                trace_id: traceId,
                span_id: serverId,
                parent_span_id: fetchId,
                name: "GET /api/cart",
                is_segment: true,
              },
            ],
          },
        ],
      ],
    ]);
    expect(link).toEqual({
      ...expectedLink,
      child: { ...expectedLink.child, sdk: "sentry.javascript.node" },
    });
  });

  test("does not count a streamed span whose segment is in the same SDK", () => {
    const tracker = createTraceLinkTracker();
    tracker.add(browserTransaction());
    // A web vital sent after its pageload: same segment, not a new service.
    const link = tracker.add([
      { sdk: { name: "sentry.javascript.react" } },
      [
        [
          { type: "span" },
          {
            items: [
              {
                trace_id: traceId,
                span_id: "938bffa38304c5e3",
                parent_span_id: pageloadId,
                name: "Largest contentful paint",
                is_segment: false,
                attributes: {
                  "sentry.segment.id": { type: "string", value: pageloadId },
                },
              },
            ],
          },
        ],
      ],
    ]);
    expect(link).toBeUndefined();
    expect(tracker.orphanCount()).toBe(0);
  });

  test("skips envelopes the receiver took before `since`", () => {
    const since = 1_800_000_000_000;
    const tracker = createTraceLinkTracker({ since });
    // An earlier run's linked trace, replayed by the receiver.
    tracker.add(receivedAtMs(browserTransaction(), since - 1000));
    expect(
      tracker.add(receivedAtMs(serverTransaction(), since - 1000)),
    ).toBeUndefined();
    expect(tracker.traceCount()).toBe(0);
    expect(tracker.orphanCount()).toBe(0);
    // The same trace sent again during this run links.
    tracker.add(receivedAtMs(browserTransaction(), since));
    expect(tracker.add(receivedAtMs(serverTransaction(), since + 5))).toEqual(
      expectedLink,
    );
  });
});
