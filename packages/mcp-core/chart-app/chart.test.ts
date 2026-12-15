import { describe, expect, it } from "vitest";
import {
  annotationBuckets,
  scaleFraction,
  shortLabel,
  valueScale,
} from "./chart";

function plotted(values: number[]) {
  const scale = valueScale(values);
  return {
    scale,
    fractions: values.map((value) => scaleFraction(scale, value)),
    baseline: scaleFraction(scale, 0),
  };
}

describe("valueScale", () => {
  it("keeps all-negative series inside the plot, with 0 at the top", () => {
    const { scale, fractions, baseline } = plotted([-4, -2]);

    expect(scale).toEqual({ bottom: -4, top: 0, step: 1 });
    for (const fraction of fractions) {
      expect(fraction).toBeGreaterThanOrEqual(0);
      expect(fraction).toBeLessThanOrEqual(1);
    }
    expect(baseline).toBe(1);
  });

  it("spans mixed-sign series with the 0 baseline between them", () => {
    const { scale, fractions, baseline } = plotted([-30, 5, 70]);

    expect(scale.bottom).toBeLessThanOrEqual(-30);
    expect(scale.top).toBeGreaterThanOrEqual(70);
    for (const fraction of fractions) {
      expect(fraction).toBeGreaterThanOrEqual(0);
      expect(fraction).toBeLessThanOrEqual(1);
    }
    expect(baseline).toBeGreaterThan(fractions[0] ?? 0);
    expect(baseline).toBeLessThan(fractions[2] ?? 1);
  });

  it("puts 0 at the bottom of an all-positive series", () => {
    const { scale, baseline } = plotted([56, 140]);

    expect(scale).toEqual({ bottom: 0, top: 150, step: 50 });
    expect(baseline).toBe(0);
  });

  it("gives an all-zero series a one-step domain", () => {
    expect(valueScale([0, 0])).toEqual({ bottom: 0, top: 1, step: 1 });
  });
});

describe("shortLabel", () => {
  it.each([
    ["a commit SHA", "3f9c2e1a3f9c2e1a3f9c2e1a3f9c2e1a3f9c2e1a", "3f9c2e1"],
    [
      "a SHA after a package",
      "frontend@3f9c2e1a3f9c2e1a3f9c2e1a3f9c2e1a3f9c2e1a",
      "frontend@3f9c2e1",
    ],
    ["a short version", "frontend@2.4.1", "frontend@2.4.1"],
    [
      "a long value",
      "/api/0/organizations/{organization_id_or_slug}/events/",
      "/api/0/organizations/{organizat…",
    ],
  ])("shortens %s", (_, label, expected) => {
    expect(shortLabel(label)).toBe(expected);
  });
});

describe("annotationBuckets", () => {
  const times = [
    "2025-09-10T23:00:00.000Z",
    "2025-09-10T23:15:00.000Z",
    "2025-09-10T23:30:00.000Z",
  ].map((time) => Date.parse(time));
  const at = (time: string) => ({
    time,
    type: "custom",
    title: "",
    description: "",
  });

  it.each([
    ["the bucket it falls in", "2025-09-10T23:20:00.000Z", 1],
    ["a bucket it starts", "2025-09-10T23:30:00.000Z", 2],
    [
      "the first bucket, when it began before the chart",
      "2025-09-10T22:00:00.000Z",
      0,
    ],
    [
      "the last bucket, when it is after its start",
      "2025-09-10T23:44:00.000Z",
      2,
    ],
  ])("puts an annotation in %s", (_, time, bucket) => {
    expect(annotationBuckets(times, [at(time)])).toEqual([bucket]);
  });
});
