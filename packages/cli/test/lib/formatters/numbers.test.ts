import { describe, expect, test } from "vitest";
import {
  appendUnitSuffix,
  fmtCount,
  fmtPct,
  formatBytes,
  formatCompactCount,
  formatCompactWithUnit,
  formatNumber,
  formatWithUnit,
} from "../../../src/lib/formatters/numbers.js";

describe("formatNumber and formatCompactCount", () => {
  test("formats finite values", () => {
    expect(formatNumber(1234.5)).toBe("1,234.5");
    expect(formatNumber(1_500_000)).toBe("1.5M");
    expect(formatCompactCount(52_000)).toBe("52K");
  });

  test("returns a dash for non-finite values", () => {
    for (const v of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(formatNumber(v)).toBe("—");
      expect(formatCompactCount(v)).toBe("—");
    }
  });
});

describe("formatWithUnit and formatCompactWithUnit", () => {
  test("appends unit suffixes for finite values", () => {
    expect(appendUnitSuffix("50", "none")).toBe("50");
    expect(formatWithUnit(1234, "millisecond")).toBe("1,234ms");
    expect(formatCompactWithUnit(52_000, "byte")).toBe("52KB");
  });

  test("returns a dash without appending a unit for non-finite values", () => {
    expect(formatWithUnit(Number.NaN, "millisecond")).toBe("—");
    expect(formatWithUnit(Number.POSITIVE_INFINITY, "byte")).toBe("—");
    expect(formatCompactWithUnit(Number.NaN, "second")).toBe("—");
    expect(formatCompactWithUnit(Number.NEGATIVE_INFINITY, "byte")).toBe("—");
  });
});

describe("formatBytes", () => {
  test("formats B, KB, MB, GB, and TB magnitudes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3_435_689)).toBe("3.3 MB");
    expect(formatBytes(1_073_741_824)).toBe("1.0 GB");
    expect(formatBytes(1024 ** 4)).toBe("1.0 TB");
  });

  test("scales negative byte values by magnitude", () => {
    expect(formatBytes(-512)).toBe("-512 B");
    expect(formatBytes(-2048)).toBe("-2.0 KB");
    expect(formatBytes(-1_048_576)).toBe("-1.0 MB");
  });

  test("returns a dash for non-finite values", () => {
    expect(formatBytes(Number.NaN)).toBe("—");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatBytes(Number.NEGATIVE_INFINITY)).toBe("—");
  });
});

describe("fmtPct and fmtCount", () => {
  test("formats finite values and returns a dash for absent or non-finite inputs", () => {
    expect(fmtPct(42.34)).toBe("42.3%");
    expect(fmtPct(null)).toBe("—");
    expect(fmtPct(undefined)).toBe("—");
    expect(fmtPct(Number.NaN)).toBe("—");
    expect(fmtPct(Number.POSITIVE_INFINITY)).toBe("—");

    expect(fmtCount(500)).toBe("500");
    expect(fmtCount(52_000)).toBe("52K");
    expect(fmtCount(null)).toBe("—");
    expect(fmtCount(undefined)).toBe("—");
    expect(fmtCount(Number.NaN)).toBe("—");
    expect(fmtCount(Number.NEGATIVE_INFINITY)).toBe("—");
  });
});
