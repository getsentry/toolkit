import { describe, expect, test } from "vitest";
import { formatLegendLabel } from "../../../src/lib/formatters/chart-presentation.js";
import {
  DARK_TEXT_COLOR,
  LIGHT_TEXT_COLOR,
  type Rgb,
} from "../../../src/lib/formatters/pixel-canvas.js";
import { renderDashboardAsSixel } from "../../../src/lib/formatters/sixel-dashboard.js";
import type { DecodedImage } from "../../../src/lib/sixel-image.js";

function renderWidget(displayType: string): {
  image: DecodedImage;
  result: ReturnType<typeof renderDashboardAsSixel>;
} {
  let captured: DecodedImage | undefined;
  const result = renderDashboardAsSixel(
    {
      widgets: [
        {
          title: "Requests",
          displayType,
          layout: { x: 0, y: 0, w: 6, h: 2 },
          data: {
            type: "timeseries",
            series: [
              {
                label: "count()",
                values: [
                  { timestamp: 1_700_000_000, value: 1 },
                  { timestamp: 1_700_000_060, value: 4 },
                ],
              },
            ],
          },
        },
      ],
    },
    {
      pixelWidth: 120,
      cellWidth: 10,
      cellHeight: 20,
      renderTextContent: () => [],
      encodeImage(image) {
        captured = image;
        return "rendered";
      },
    },
  );

  if (!captured) {
    throw new Error("Test encoder did not receive a dashboard image");
  }
  return { image: captured, result };
}

function countPixels(
  image: DecodedImage,
  color: [number, number, number],
): number {
  let count = 0;
  for (let offset = 0; offset < image.data.length; offset += 4) {
    if (
      image.data[offset] === color[0] &&
      image.data[offset + 1] === color[1] &&
      image.data[offset + 2] === color[2]
    ) {
      count += 1;
    }
  }
  return count;
}

describe("dashboard chart rendering", () => {
  test("uses heatmap cells only for heatmap widgets", () => {
    const heatmapCell: [number, number, number] = [80, 120, 200];
    const line = renderWidget("line");
    const heatmap = renderWidget("heatmap");

    expect(line.result).toEqual({ output: "rendered" });
    expect(heatmap.result).toEqual({ output: "rendered" });
    expect(countPixels(line.image, heatmapCell)).toBe(0);
    expect(countPixels(heatmap.image, heatmapCell)).toBeGreaterThan(0);
  });

  test("uses compact aggregate names in the graphics legend", () => {
    expect(formatLegendLabel("p50(span.duration)")).toEqual({
      text: "p50 span.duration",
      abbreviated: false,
    });
    expect(formatLegendLabel("p95(value,web.vital,distribution,none)")).toEqual(
      {
        text: "p95 web.vital",
        abbreviated: true,
      },
    );
    expect(
      formatLegendLabel("p95(value,backend.duration,distribution,none)"),
    ).toEqual({ text: "p95 backend.dur...", abbreviated: true });
    expect(formatLegendLabel("GET /api/projects")).toEqual({
      text: "GET /api/projects",
      abbreviated: false,
    });
  });

  test("centers the no-data state inside a chart widget", () => {
    let captured: DecodedImage | undefined;
    const result = renderDashboardAsSixel(
      {
        widgets: [
          {
            title: "Cost by Agent",
            displayType: "line",
            layout: { x: 0, y: 0, w: 6, h: 3 },
            data: { type: "timeseries", series: [] },
          },
        ],
      },
      {
        pixelWidth: 180,
        cellWidth: 10,
        cellHeight: 20,
        renderTextContent: () => [],
        encodeImage(image) {
          captured = image;
          return "rendered";
        },
      },
    );

    if (!captured) {
      throw new Error("Test encoder did not receive a dashboard image");
    }

    expect(result).toEqual({ output: "rendered" });
    expect(
      countPixelsInRegion(captured, [128, 128, 128], {
        x: 10,
        y: 20,
        width: 70,
        height: 20,
      }),
    ).toBe(0);
    expect(
      countPixelsInRegion(captured, [128, 128, 128], {
        x: 50,
        y: 160,
        width: 80,
        height: 40,
      }),
    ).toBeGreaterThan(0);
  });
});

describe("dashboard text color", () => {
  /** Renders a chart with a legend above a widget that shows only text. */
  function renderTextWidgets(textColor: Rgb | undefined): DecodedImage {
    let captured: DecodedImage | undefined;
    renderDashboardAsSixel(
      {
        widgets: [
          {
            title: "Requests",
            displayType: "line",
            layout: { x: 0, y: 0, w: 6, h: 2 },
            data: {
              type: "timeseries",
              series: [
                {
                  label: "count()",
                  values: [
                    { timestamp: 1_700_000_000, value: 1 },
                    { timestamp: 1_700_000_060, value: 4 },
                  ],
                },
              ],
            },
          },
          {
            title: "Issues",
            displayType: "table",
            layout: { x: 0, y: 2, w: 6, h: 1 },
            data: { type: "unsupported", reason: "issue" },
          },
        ],
      },
      {
        pixelWidth: 240,
        cellWidth: 10,
        cellHeight: 20,
        renderTextContent: () => ["Not yet supported"],
        encodeImage(image) {
          captured = image;
          return "rendered";
        },
        textColor,
      },
    );
    if (!captured) {
      throw new Error("Test encoder did not receive a dashboard image");
    }
    return captured;
  }

  const regions = {
    chartTitle: { x: 0, y: 0, width: 240, height: 20 },
    legend: { x: 10, y: 200, width: 220, height: 20 },
    textTitle: { x: 0, y: 240, width: 240, height: 20 },
    textContent: { x: 10, y: 260, width: 220, height: 20 },
  };

  test.each([
    { name: "a light background", textColor: DARK_TEXT_COLOR },
    { name: "a dark background", textColor: LIGHT_TEXT_COLOR },
  ])(
    "draws titles, legend and widget text in the color for $name",
    ({ textColor }) => {
      const other =
        textColor === DARK_TEXT_COLOR ? LIGHT_TEXT_COLOR : DARK_TEXT_COLOR;
      const image = renderTextWidgets(textColor);

      for (const region of Object.values(regions)) {
        expect(countPixelsInRegion(image, textColor, region)).toBeGreaterThan(
          0,
        );
      }
      expect(countPixels(image, other)).toBe(0);
    },
  );

  test("uses the light text color when no color is given", () => {
    const image = renderTextWidgets(undefined);

    for (const region of Object.values(regions)) {
      expect(
        countPixelsInRegion(image, LIGHT_TEXT_COLOR, region),
      ).toBeGreaterThan(0);
    }
    expect(countPixels(image, DARK_TEXT_COLOR)).toBe(0);
  });
});

function countPixelsInRegion(
  image: DecodedImage,
  color: [number, number, number],
  region: { x: number; y: number; width: number; height: number },
): number {
  let count = 0;
  const endX = region.x + region.width;
  const endY = region.y + region.height;
  for (let y = region.y; y < endY; y += 1) {
    for (let x = region.x; x < endX; x += 1) {
      const offset = (y * image.width + x) * 4;
      if (
        image.data[offset] === color[0] &&
        image.data[offset + 1] === color[1] &&
        image.data[offset + 2] === color[2]
      ) {
        count += 1;
      }
    }
  }
  return count;
}
