import { describe, expect, test, vi } from "vitest";
import { assert as fcAssert, integer, property, tuple } from "fast-check";
import {
  contrastRatio,
  createPixelCanvas,
  DARK_TEXT_COLOR,
  drawPixelText,
  LIGHT_TEXT_COLOR,
  type Rgb,
  textColorForBackground,
} from "../../../src/lib/formatters/pixel-canvas.js";
import { getSpleenGlyph } from "../../../src/lib/formatters/spleen-font.js";
import { DEFAULT_NUM_RUNS } from "../../model-based/helpers.js";

function opaquePixelCount(image: { data: Uint8Array }): number {
  let count = 0;
  for (let index = 3; index < image.data.length; index += 4) {
    if (image.data[index] === 255) {
      count += 1;
    }
  }
  return count;
}

describe("drawPixelText", () => {
  test("uses Spleen's native 8x16 raster at terminal cell size", () => {
    const image = createPixelCanvas({ width: 8, height: 16 });

    drawPixelText(image, "A", {
      x: 0,
      y: 0,
      cellWidth: 8,
      cellHeight: 16,
      maxColumns: 1,
      color: [255, 255, 255],
    });

    expect(opaquePixelCount(image)).toBe(44);
    expect(image.data[(2 * image.width + 2) * 4 + 3]).toBe(255);
    // oxlint-disable-next-line oxc/erasing-op -- This test intentionally exercises the zero-valued pixel operation.
    expect(image.data[(0 * image.width + 1) * 4 + 3]).toBe(0);
  });

  test("keeps Spleen's native box and block glyphs for dashboard content", () => {
    expect([...getSpleenGlyph("▀")]).toEqual([
      255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect([...getSpleenGlyph("─")]).toEqual([
      0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  test("uses a question mark for unsupported text glyphs", () => {
    expect([...getSpleenGlyph("\u6f22")]).toEqual([...getSpleenGlyph("?")]);
  });

  test("includes the dashboard axis, sparkline, and ellipsis glyphs", () => {
    const questionMark = [...getSpleenGlyph("?")];
    for (const character of [
      "│",
      "└",
      "┤",
      "┬",
      "…",
      "▁",
      "▂",
      "▃",
      "▄",
      "▅",
      "▆",
      "▇",
      "░",
      "▓",
      "■",
    ]) {
      expect([...getSpleenGlyph(character)]).not.toEqual(questionMark);
    }
  });

  test("renders accented labels and typographic punctuation legibly", () => {
    const rendered = renderText("Café — 50…");
    const expected = renderText("Cafe - 50…");

    expect(rendered.data).toEqual(expected.data);
  });

  test("does not normalize text outside its visible width", () => {
    const normalize = vi.spyOn(String.prototype, "normalize");
    const image = createPixelCanvas({ width: 8, height: 16 });

    try {
      drawPixelText(image, `A${"é".repeat(100)}`, {
        x: 0,
        y: 0,
        cellWidth: 8,
        cellHeight: 16,
        maxColumns: 1,
        color: [255, 255, 255],
      });

      expect(normalize).not.toHaveBeenCalled();
    } finally {
      normalize.mockRestore();
    }
  });

  test("fills non-integer terminal cells with proportional bitmap scaling", () => {
    const image = createPixelCanvas({ width: 9, height: 18 });

    drawPixelText(image, "A", {
      x: 0,
      y: 0,
      cellWidth: 9,
      cellHeight: 18,
      maxColumns: 1,
      color: [255, 255, 255],
    });

    expect(opaquePixelCount(image)).toBe(48);
    expect(image.data[(2 * image.width + 3) * 4 + 3]).toBe(255);
  });

  test("uses proportional scaling for larger cells", () => {
    const image = createPixelCanvas({ width: 12, height: 26 });

    drawPixelText(image, "A", {
      x: 0,
      y: 0,
      cellWidth: 12,
      cellHeight: 26,
      maxColumns: 1,
      color: [255, 255, 255],
    });

    expect(opaquePixelCount(image)).toBe(106);
  });

  test("never draws outside an undersized terminal cell", () => {
    const image = createPixelCanvas({ width: 16, height: 16 });

    drawPixelText(image, "AA", {
      x: 4,
      y: 4,
      cellWidth: 4,
      cellHeight: 8,
      maxColumns: 2,
      color: [255, 255, 255],
    });

    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const opaque = image.data[(y * image.width + x) * 4 + 3] === 255;
        if (opaque) {
          expect(x).toBeGreaterThanOrEqual(4);
          expect(x).toBeLessThan(12);
          expect(y).toBeGreaterThanOrEqual(4);
          expect(y).toBeLessThan(12);
        }
      }
    }
  });
});

function renderText(text: string) {
  const image = createPixelCanvas({ width: 160, height: 16 });
  drawPixelText(image, text, {
    x: 0,
    y: 0,
    cellWidth: 8,
    cellHeight: 16,
    maxColumns: 20,
    color: [255, 255, 255],
  });
  return image;
}

describe("textColorForBackground", () => {
  test("keeps the light text color when the background is unknown", () => {
    expect(textColorForBackground(undefined)).toEqual(LIGHT_TEXT_COLOR);
  });

  test.each([
    { name: "white", background: [255, 255, 255], expected: DARK_TEXT_COLOR },
    { name: "#f0f0f0", background: [240, 240, 240], expected: DARK_TEXT_COLOR },
    {
      name: "Solarized Light",
      background: [253, 246, 227],
      expected: DARK_TEXT_COLOR,
    },
    { name: "#1e1e1e", background: [30, 30, 30], expected: LIGHT_TEXT_COLOR },
    { name: "black", background: [0, 0, 0], expected: LIGHT_TEXT_COLOR },
    {
      name: "Solarized Dark",
      background: [0, 43, 54],
      expected: LIGHT_TEXT_COLOR,
    },
  ] satisfies { name: string; background: Rgb; expected: Rgb }[])(
    "picks a color with at least 4.5:1 contrast on $name",
    ({ background, expected }) => {
      const color = textColorForBackground(background);
      expect(color).toEqual(expected);
      expect(contrastRatio(color, background)).toBeGreaterThanOrEqual(4.5);
    },
  );

  test("property: never picks the color with the lower contrast", () => {
    const channel = integer({ min: 0, max: 255 });
    fcAssert(
      property(tuple(channel, channel, channel), (background) => {
        const color = textColorForBackground(background);
        const other =
          color === DARK_TEXT_COLOR ? LIGHT_TEXT_COLOR : DARK_TEXT_COLOR;
        expect(contrastRatio(color, background)).toBeGreaterThanOrEqual(
          contrastRatio(other, background),
        );
        // A mid gray is the worst case, where both colors give about 3.5:1.
        expect(contrastRatio(color, background)).toBeGreaterThanOrEqual(3.5);
      }),
      { numRuns: DEFAULT_NUM_RUNS },
    );
  });
});
