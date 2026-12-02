/**
 * Sparkline and downsample handling of points with no measurement.
 *
 * Invariants for numeric input live in sparkline.property.test.ts.
 */

import { describe, expect, test } from "vitest";
import {
  downsample,
  downsampleFlags,
  sparkline,
} from "../../../src/lib/formatters/sparkline.js";

describe("downsample", () => {
  test("averages only measured points in a bucket", () => {
    expect(downsample([100, null, 300, 500], 2)).toEqual([100, 400]);
  });

  test("keeps a bucket with no measurement null", () => {
    expect(downsample([null, null, 0, 0], 2)).toEqual([null, 0]);
  });

  test("ignores non-finite values inside buckets", () => {
    expect(
      downsample([100, Number.NaN, Number.POSITIVE_INFINITY, 300], 2),
    ).toEqual([100, 300]);
    expect(
      downsample([Number.NaN, Number.NEGATIVE_INFINITY, 10, 20], 2),
    ).toEqual([null, 15]);
  });

  test("floors fractional target lengths and handles non-positive or NaN lengths", () => {
    expect(downsample([10, 20, 30, 40, 50], 2.5)).toEqual([15, 40]);
    expect(downsample([10, 20, 30], 0)).toEqual([]);
    expect(downsample([10, 20, 30], -2)).toEqual([]);
    expect(downsample([10, 20, 30], 0.5)).toEqual([]);
    expect(downsample([10, 20, 30], Number.NaN)).toEqual([]);
    expect(downsample([10, 20, 30], Number.POSITIVE_INFINITY)).toEqual([
      10, 20, 30,
    ]);
  });
});

describe("sparkline", () => {
  test("renders an unmeasured point as a gap, not a zero", () => {
    expect(sparkline([0, null, 8])).toBe("⎽ █");
  });

  test("renders all-unmeasured input as gaps", () => {
    expect(sparkline([null, null, null])).toBe("   ");
  });

  test("renders non-finite points as gaps without poisoning other bars", () => {
    expect(sparkline([4, Number.NaN, 8])).toBe("▅ █");
    expect(sparkline([4, Number.POSITIVE_INFINITY, 8])).toBe("▅ █");
    expect(sparkline([Number.NaN, Number.NEGATIVE_INFINITY])).toBe("  ");
  });

  test("renders negative values on the baseline instead of inverting heights", () => {
    expect(sparkline([-10, -5, -1])).toBe("⎽⎽⎽");
    expect(sparkline([-5, 0, 10])).toBe("⎽⎽█");
  });

  test("respects fractional, non-positive, and NaN widths", () => {
    expect(sparkline([1, 2, 3, 4, 5], 2.5)).toHaveLength(2);
    expect(sparkline([1, 2, 3], 0)).toBe("");
    expect(sparkline([1, 2, 3], -3)).toBe("");
    expect(sparkline([1, 2, 3], 0.5)).toBe("");
    expect(sparkline([1, 2, 3], Number.NaN)).toBe("");
  });
});

describe("downsampleFlags", () => {
  test("returns the input when it already fits", () => {
    const flags = [false, true, false];
    expect(downsampleFlags(flags, 8)).toBe(flags);
  });

  test("flags a target bucket when any source point is flagged", () => {
    const flags = [false, false, false, false, false, false, false, true];
    expect(downsampleFlags(flags, 4)).toEqual([false, false, false, true]);
  });

  test("uses the same bucket boundaries as downsample", () => {
    // 5 points into 2 buckets: [0,1] and [2,3,4]
    expect(downsampleFlags([true, false, false, false, false], 2)).toEqual([
      true,
      false,
    ]);
    expect(downsampleFlags([false, false, true, false, false], 2)).toEqual([
      false,
      true,
    ]);
  });

  test("floors fractional target lengths and handles non-positive or NaN lengths", () => {
    expect(downsampleFlags([true, false, false, false, false], 2.5)).toEqual([
      true,
      false,
    ]);
    expect(downsampleFlags([true, false], 0)).toEqual([]);
    expect(downsampleFlags([true, false], -1)).toEqual([]);
    expect(downsampleFlags([true, false], 0.9)).toEqual([]);
    expect(downsampleFlags([true, false], Number.NaN)).toEqual([]);
  });
});
