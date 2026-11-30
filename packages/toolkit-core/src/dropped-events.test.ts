import { describe, expect, it } from "vitest";
import {
  dashboardDroppedEventsDatasets,
  summarizeDroppedEvents,
} from "./dropped-events";

const HOUR = 3_600_000;
const START = 1_700_000_000_000;

function bucket(
  over: Partial<{
    outcome: string;
    reason: string;
    start: number;
    count: number;
    tags: string[];
  }>,
) {
  return {
    outcome: "rate_limited",
    reason: "key_quota",
    start: START,
    count: 0,
    ...over,
  };
}

describe("summarizeDroppedEvents", () => {
  it("summarizes material unintentional drops", () => {
    expect(
      summarizeDroppedEvents({
        droppedEvents: [
          bucket({ count: 300, tags: ["unintentional"] }),
          bucket({
            reason: "spike_protection",
            outcome: "abuse",
            start: START + HOUR,
            count: 100,
            tags: ["unintentional"],
          }),
          bucket({ reason: "sample_rate", count: 5000, tags: ["intentional"] }),
        ],
        acceptedEvents: [
          bucket({ outcome: "accepted", count: 300 }),
          bucket({ outcome: "accepted", start: START + HOUR, count: 2000 }),
        ],
      }),
    ).toEqual({
      totalDropped: 400,
      share: 400 / 2700,
      dominantReasons: ["key_quota", "spike_protection"],
    });
  });

  it("returns null below the materiality threshold", () => {
    expect(
      summarizeDroppedEvents({
        droppedEvents: [bucket({ count: 10, tags: ["unintentional"] })],
        acceptedEvents: [bucket({ outcome: "accepted", count: 10_000 })],
      }),
    ).toBeNull();
  });

  it("returns null when every drop is intentional", () => {
    expect(
      summarizeDroppedEvents({
        droppedEvents: [bucket({ count: 5000, tags: ["intentional"] })],
        acceptedEvents: [bucket({ outcome: "accepted", count: 100 })],
      }),
    ).toBeNull();
  });
});

describe("dashboardDroppedEventsDatasets", () => {
  it("returns each time-series widget dataset once, in widget order", () => {
    expect(
      dashboardDroppedEventsDatasets([
        { widgetType: "spans", displayType: "line" },
        { widgetType: "error-events", displayType: "bar" },
        { widgetType: "spans", displayType: "area" },
        { widgetType: "tracemetrics", displayType: "top_n" },
        { widgetType: "logs", displayType: "area" },
      ]),
    ).toEqual(["spans", "errors", "tracemetrics", "logs"]);
  });

  it("skips widgets without time series or without dropped data", () => {
    expect(
      dashboardDroppedEventsDatasets([
        { widgetType: "spans", displayType: "table" },
        { widgetType: "logs", displayType: "big_number" },
        { widgetType: "issue", displayType: "line" },
        { widgetType: "transaction-like", displayType: "line" },
        { widgetType: null, displayType: "line" },
        { widgetType: "spans", displayType: null },
      ]),
    ).toEqual([]);
  });
});
