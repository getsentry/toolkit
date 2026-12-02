/**
 * Tests for getSpanTreeLines time-window wiring into getDetailedTrace.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../src/lib/api-client.js";
import { getSpanTreeLines } from "../../src/lib/span-tree.js";
import type { SentryEvent } from "../../src/types/index.js";

const TRACE_ID = "aaaa1111bbbb2222cccc3333dddd4444";

function eventWithTrace(overrides: Partial<SentryEvent> = {}): SentryEvent {
  return {
    eventID: "event-1",
    contexts: { trace: { trace_id: TRACE_ID } },
    ...overrides,
  };
}

describe("getSpanTreeLines", () => {
  let getDetailedTraceSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    getDetailedTraceSpy = vi.spyOn(apiClient, "getDetailedTrace");
    getDetailedTraceSpy.mockResolvedValue([]);
  });

  afterEach(() => {
    getDetailedTraceSpy.mockRestore();
  });

  test("passes dateCreated as unix timestamp when the event time is known", async () => {
    const dateCreated = "2026-09-13T22:00:00.000Z";
    await getSpanTreeLines("my-org", eventWithTrace({ dateCreated }), 3);

    expect(getDetailedTraceSpy).toHaveBeenCalledWith("my-org", TRACE_ID, {
      timestamp: Date.parse(dateCreated) / 1000,
    });
  });

  test("omits timestamp when dateCreated is missing so lookup can widen", async () => {
    await getSpanTreeLines("my-org", eventWithTrace(), 3);

    expect(getDetailedTraceSpy).toHaveBeenCalledWith("my-org", TRACE_ID, {});
  });

  test("does not fetch when the event has no trace id", async () => {
    await getSpanTreeLines("my-org", { eventID: "event-1" }, 3);

    expect(getDetailedTraceSpy).not.toHaveBeenCalled();
  });

  test("returns empty lines and spans for non-positive, NaN, or -Infinity maxDepth", async () => {
    getDetailedTraceSpy.mockResolvedValue([
      {
        event_id: "span-1",
        span_id: "1111111111111111",
        op: "http.server",
        description: "GET /",
        start_timestamp: 1000,
        timestamp: 1001,
        children: [
          {
            event_id: "span-2",
            span_id: "2222222222222222",
            op: "db.query",
            description: "SELECT 1",
            start_timestamp: 1000,
            timestamp: 1000.5,
          },
        ],
      },
    ]);

    for (const depth of [0, -1, 0.5, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const result = await getSpanTreeLines("my-org", eventWithTrace(), depth);
      expect(result.success).toBe(true);
      expect(result.lines).toEqual([]);
      expect(result.spans).toEqual([]);
    }
  });
});
