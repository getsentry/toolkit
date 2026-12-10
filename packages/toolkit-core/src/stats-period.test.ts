import { describe, expect, it } from "vitest";
import {
  issueChartInterval,
  outcomesIntervalToSeconds,
  statsIntervalToSeconds,
  statsPeriodToSeconds,
} from "./stats-period";

describe("statsPeriodToSeconds", () => {
  it.each([
    ["30s", 30],
    ["5m", 300],
    ["24h", 86_400],
    ["7d", 604_800],
    ["2w", 1_209_600],
  ])("parses %s", (period, seconds) => {
    expect(statsPeriodToSeconds(period)).toBe(seconds);
  });

  it.each(["", "1hr", "hourly", "1.5h", "h"])("rejects %s", (period) => {
    expect(statsPeriodToSeconds(period)).toBeUndefined();
  });
});

describe("statsIntervalToSeconds", () => {
  it.each([
    ["60", 60],
    ["30s", 30],
    ["1h", 3600],
    ["1d", 86_400],
  ])("parses %s", (interval, seconds) => {
    expect(statsIntervalToSeconds(interval)).toBe(seconds);
  });

  it.each(["", "1hr", "1.5h", "h"])("rejects %s", (interval) => {
    expect(statsIntervalToSeconds(interval)).toBeUndefined();
  });
});

describe("outcomesIntervalToSeconds", () => {
  it.each([
    ["1m", 60],
    ["15m", 900],
    ["1h", 3600],
    ["6h", 21_600],
    ["1d", 86_400],
  ])("parses %s", (interval, seconds) => {
    expect(outcomesIntervalToSeconds(interval)).toBe(seconds);
  });

  it.each(["30s", "0m", "7m", "5h", "2d", "1w", "1hr"])(
    "rejects %s",
    (interval) => {
      expect(outcomesIntervalToSeconds(interval)).toBeUndefined();
    },
  );
});

describe("issueChartInterval", () => {
  it.each([
    ["90d", "1d"],
    ["30d", "12h"],
    ["14d", "4h"],
    ["7d", "2h"],
    ["48h", "1h"],
    ["24h", "20m"],
    ["12h", "5m"],
    ["3h", "2m"],
    ["1h", "1m"],
  ])("picks the issue page's bucket for %s", (period, interval) => {
    expect(issueChartInterval(statsPeriodToSeconds(period) ?? 0)).toBe(
      interval,
    );
  });
});
