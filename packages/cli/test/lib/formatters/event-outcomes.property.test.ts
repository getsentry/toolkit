/**
 * Invariants of the per-bucket series `event analytics --time-series` gives each
 * row. Examples of the summary and its rendering are in
 * event-outcomes.test.ts.
 */

import type { ListOrganizationEventsDroppedResponse } from "@sentry/api";
import {
  array,
  constantFrom,
  assert as fcAssert,
  integer,
  property,
  record,
} from "fast-check";
import { describe, expect, test } from "vitest";
import { summarizeEventOutcomes } from "../../../src/lib/formatters/event-outcomes.js";
import { DEFAULT_NUM_RUNS } from "../../model-based/helpers.js";

const INTERVAL = 3_600_000;
/** An unaligned range start, as a relative period gives */
const RANGE_START = 1_700_000_123_456;
const BUCKETS = 24;

type Bucket = ListOrganizationEventsDroppedResponse["droppedEvents"][number];

const alignedStart = Math.floor(RANGE_START / INTERVAL) * INTERVAL;

const bucketArb = record({
  outcome: constantFrom("rate_limited", "filtered"),
  reason: constantFrom("key_quota", "spike_protection", "error_message"),
  index: integer({ min: 0, max: BUCKETS - 1 }),
  count: integer({ min: 1, max: 1000 }),
}).map(({ outcome, reason, index, count }): Bucket => ({
  type: "system",
  category: "error",
  outcome,
  reason,
  start: alignedStart + index * INTERVAL,
  end: alignedStart + (index + 1) * INTERVAL,
  count,
  tags: [],
}));

function response(
  droppedEvents: Bucket[],
): ListOrganizationEventsDroppedResponse {
  return {
    meta: {
      dataset: "errors",
      start: RANGE_START,
      end: RANGE_START + (BUCKETS - 1) * INTERVAL,
      interval: INTERVAL,
      suppressedDrops: [],
    },
    droppedEvents,
    acceptedEvents: [],
  };
}

describe("property: summarizeEventOutcomes series", () => {
  test("each row's series covers every bucket of the range and sums to its events", () => {
    fcAssert(
      property(array(bucketArb, { maxLength: 40 }), (buckets) => {
        for (const row of summarizeEventOutcomes(response(buckets), {
          series: true,
        })) {
          const series = row.series ?? [];
          expect(series.map((point) => point.start)).toEqual(
            Array.from(
              { length: BUCKETS },
              (_, index) => alignedStart + index * INTERVAL,
            ),
          );
          expect(series.reduce((sum, point) => sum + point.count, 0)).toBe(
            row.events,
          );
        }
      }),
      { numRuns: DEFAULT_NUM_RUNS },
    );
  });

  test("rows get no series unless asked", () => {
    fcAssert(
      property(array(bucketArb, { maxLength: 10 }), (buckets) => {
        for (const row of summarizeEventOutcomes(response(buckets))) {
          expect(row.series).toBeUndefined();
        }
      }),
      { numRuns: DEFAULT_NUM_RUNS },
    );
  });
});
