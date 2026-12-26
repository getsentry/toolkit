import { describe, expect, test } from "vitest";
import type { ChartModel } from "../../../src/lib/formatters/chart-core.js";
import {
  formatLegendLabel,
  renderChartWithLabels,
} from "../../../src/lib/formatters/chart-presentation.js";

const SAMPLE_MODEL: ChartModel = {
  kind: "timeseries",
  series: [
    { label: "alpha", values: [10, 20, 30, 40] },
    { label: "beta", values: [5, 15, 25, 35] },
  ],
  buckets: 4,
  maxVal: 75,
  stacked: true,
};

function hasOpaquePixelsInRows(
  image: { width: number; height: number; data: Uint8Array },
  yStart: number,
  yEnd: number,
): boolean {
  for (let y = yStart; y < yEnd; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (image.data[(y * image.width + x) * 4 + 3] === 255) {
        return true;
      }
    }
  }
  return false;
}

describe("formatLegendLabel", () => {
  test("guards NaN, non-positive, and fractional availableColumns", () => {
    expect(formatLegendLabel("count()", Number.NaN)).toEqual({
      text: "",
      abbreviated: true,
    });
    expect(formatLegendLabel("count()", 0)).toEqual({
      text: "",
      abbreviated: true,
    });
    expect(formatLegendLabel("count()", -3)).toEqual({
      text: "",
      abbreviated: true,
    });
    expect(formatLegendLabel("long_series_name", 4.9)).toEqual({
      text: "l...",
      abbreviated: true,
    });
  });

  test("formats aggregate and equation expressions cleanly", () => {
    expect(formatLegendLabel("equation|count() / 60")).toEqual({
      text: "equation",
      abbreviated: true,
    });
    expect(formatLegendLabel("p95(span.duration)")).toEqual({
      text: "p95 span.duration",
      abbreviated: false,
    });
  });
});

describe("renderChartWithLabels", () => {
  test("returns undefined for non-finite or invalid layout dimensions", () => {
    const base = {
      width: 120,
      height: 80,
      cellWidth: 8,
      cellHeight: 16,
      gutterColumns: 4,
      maximumLabel: "75",
    };

    expect(
      renderChartWithLabels(SAMPLE_MODEL, { ...base, width: Number.NaN }),
    ).toBeUndefined();
    expect(
      renderChartWithLabels(SAMPLE_MODEL, {
        ...base,
        height: Number.POSITIVE_INFINITY,
      }),
    ).toBeUndefined();
    expect(
      renderChartWithLabels(SAMPLE_MODEL, { ...base, cellWidth: 0 }),
    ).toBeUndefined();
    expect(
      renderChartWithLabels(SAMPLE_MODEL, { ...base, cellHeight: -16 }),
    ).toBeUndefined();
    expect(
      renderChartWithLabels(SAMPLE_MODEL, { ...base, gutterColumns: -1 }),
    ).toBeUndefined();
  });

  test("omits empty legend swatches when canvas width leaves no room for a label", () => {
    // 2 columns wide (width=16, cellWidth=8), 4 rows tall (height=64, cellHeight=16):
    // hasLegend=true, hasAxisLabels=false, footer starts at y = plotHeight + 1 = 48.
    const image = renderChartWithLabels(SAMPLE_MODEL, {
      width: 16,
      height: 64,
      cellWidth: 8,
      cellHeight: 16,
      gutterColumns: 0,
      maximumLabel: "75",
    });

    expect(image).toBeDefined();
    expect(hasOpaquePixelsInRows(image!, 48, 64)).toBe(false);
  });
});
