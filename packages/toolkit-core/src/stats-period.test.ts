import { describe, expect, it } from "vitest";
import {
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

  it("rejects periods whose value or scaled seconds exceed MAX_SAFE_INTEGER", () => {
    expect(statsPeriodToSeconds(`${"9".repeat(400)}s`)).toBeUndefined();
    expect(statsPeriodToSeconds("9007199254740992s")).toBeUndefined();
    expect(statsPeriodToSeconds("150119987579017w")).toBeUndefined();
    expect(statsPeriodToSeconds(`${Number.MAX_SAFE_INTEGER}s`)).toBe(
      Number.MAX_SAFE_INTEGER,
    );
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

  it("rejects intervals that overflow safe integer seconds", () => {
    expect(statsIntervalToSeconds("9".repeat(400))).toBeUndefined();
    expect(statsIntervalToSeconds("9007199254740992")).toBeUndefined();
    expect(statsIntervalToSeconds("150119987579017w")).toBeUndefined();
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
