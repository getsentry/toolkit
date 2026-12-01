import { describe, expect, test } from "vitest";
import {
  computeSpanDurationMs,
  formatAxisTimestamp,
  formatDurationCompact,
  formatDurationCompactMs,
  formatDurationVerbose,
  formatLocalDateTime,
  formatLocalTime,
  formatUtcTimestamp,
} from "../../../src/lib/formatters/time-utils.js";
import type { TraceSpan } from "../../../src/types/index.js";

describe("formatLocalDateTime", () => {
  // 2025-11-16T12:00:00Z in epoch milliseconds.
  const epochMilliseconds = 1_763_294_400_000;

  test("treats numbers as epoch milliseconds", () => {
    expect(formatLocalDateTime(epochMilliseconds)).toBe(
      new Date(epochMilliseconds).toLocaleString(),
    );
  });

  test("formats ISO date strings", () => {
    const iso = new Date(epochMilliseconds).toISOString();
    expect(formatLocalDateTime(iso)).toBe(
      new Date(epochMilliseconds).toLocaleString(),
    );
  });

  test("returns a dash for missing or invalid input", () => {
    expect(formatLocalDateTime(undefined)).toBe("—");
    expect(formatLocalDateTime(null)).toBe("—");
    expect(formatLocalDateTime("")).toBe("—");
    expect(formatLocalDateTime("not-a-date")).toBe("—");
    expect(formatLocalDateTime(Number.NaN)).toBe("—");
  });
});

describe("formatLocalTime", () => {
  const epochMilliseconds = 1_763_294_400_000;

  test("formats epoch milliseconds and ISO strings as a time of day", () => {
    const expected = new Date(epochMilliseconds).toLocaleTimeString();
    expect(formatLocalTime(epochMilliseconds)).toBe(expected);
    expect(formatLocalTime(new Date(epochMilliseconds).toISOString())).toBe(
      expected,
    );
  });

  test("returns a dash for missing or invalid input", () => {
    expect(formatLocalTime(undefined)).toBe("—");
    expect(formatLocalTime("not-a-date")).toBe("—");
  });
});

describe("formatAxisTimestamp", () => {
  const timestamp = Date.UTC(2024, 0, 15, 10, 30) / 1000;
  const date = new Date(timestamp * 1000);

  test("uses clock time for periods shorter than two days", () => {
    expect(formatAxisTimestamp(timestamp, 1)).toBe(
      `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`,
    );
  });

  test("formats the Unix epoch instead of treating it as missing", () => {
    const epoch = new Date(0);
    expect(formatAxisTimestamp(0, 1)).toBe(
      `${String(epoch.getHours()).padStart(2, "0")}:${String(epoch.getMinutes()).padStart(2, "0")}`,
    );
    expect(formatAxisTimestamp(0, 7)).toBe(
      `${String(epoch.getMonth() + 1).padStart(2, "0")}/${String(epoch.getDate()).padStart(2, "0")}`,
    );
  });

  test("uses calendar dates for multi-day periods", () => {
    expect(formatAxisTimestamp(timestamp, 7)).toBe(
      `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`,
    );
    expect(formatAxisTimestamp(timestamp, 31)).toBe(`Jan ${date.getDate()}`);
  });

  test("returns a dash for invalid or out-of-range timestamps", () => {
    expect(formatAxisTimestamp(Number.NaN, 1)).toBe("—");
    expect(formatAxisTimestamp(Number.POSITIVE_INFINITY, 7)).toBe("—");
    expect(formatAxisTimestamp(1e16, 31)).toBe("—");
  });
});

describe("formatUtcTimestamp", () => {
  test("formats valid epoch milliseconds in UTC", () => {
    expect(formatUtcTimestamp(Date.UTC(2025, 10, 16, 12, 34, 56, 789))).toBe(
      "2025-11-16 12:34:56",
    );
  });

  test("returns a dash instead of throwing on invalid or out-of-range timestamps", () => {
    expect(formatUtcTimestamp(Number.NaN)).toBe("—");
    expect(formatUtcTimestamp(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatUtcTimestamp(1e16)).toBe("—");
  });
});

describe("non-finite duration formatting", () => {
  test("formatDurationCompact returns a dash for NaN and Infinity", () => {
    expect(formatDurationCompact(Number.NaN)).toBe("—");
    expect(formatDurationCompact(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatDurationCompact(Number.NEGATIVE_INFINITY)).toBe("—");
  });

  test("formatDurationCompactMs returns a dash for NaN and Infinity", () => {
    expect(formatDurationCompactMs(Number.NaN)).toBe("—");
    expect(formatDurationCompactMs(Number.POSITIVE_INFINITY)).toBe("—");
  });

  test("formatDurationVerbose returns a dash for NaN and Infinity", () => {
    expect(formatDurationVerbose(Number.NaN)).toBe("—");
    expect(formatDurationVerbose(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatDurationVerbose(Number.NEGATIVE_INFINITY)).toBe("—");
  });
});

describe("computeSpanDurationMs non-finite guards", () => {
  test("returns undefined when start_timestamp is non-finite or difference overflows", () => {
    expect(
      computeSpanDurationMs({
        start_timestamp: Number.NEGATIVE_INFINITY,
        end_timestamp: 1000,
      } as TraceSpan),
    ).toBeUndefined();
    expect(
      computeSpanDurationMs({
        start_timestamp: Number.NaN,
        end_timestamp: 1000,
      } as TraceSpan),
    ).toBeUndefined();
    expect(
      computeSpanDurationMs({
        start_timestamp: -Number.MAX_VALUE,
        end_timestamp: Number.MAX_VALUE,
      } as TraceSpan),
    ).toBeUndefined();
  });
});
