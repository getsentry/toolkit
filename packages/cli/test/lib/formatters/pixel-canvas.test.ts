import { describe, expect, test, vi } from "vitest";
import {
  blitPixelImage,
  createPixelCanvas,
  drawPixelRect,
  drawPixelText,
} from "../../../src/lib/formatters/pixel-canvas.js";
import { getSpleenGlyph } from "../../../src/lib/formatters/spleen-font.js";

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

  test("skips combining marks in NFD-decomposed text instead of drawing question marks", () => {
    const decomposed = renderText("Cafe\u0301 na\u0069\u0308ve");
    const composed = renderText("Café naïve");
    const ascii = renderText("Cafe naive");

    expect(decomposed.data).toEqual(composed.data);
    expect(decomposed.data).toEqual(ascii.data);
  });

  test("guards non-finite coordinates, cell dimensions, and fractional maxColumns", () => {
    const image = createPixelCanvas({ width: 24, height: 16 });
    drawPixelText(image, "ABC", {
      x: Number.NaN,
      y: 0,
      cellWidth: 8,
      cellHeight: 16,
      maxColumns: 3,
      color: [255, 255, 255],
    });
    drawPixelText(image, "ABC", {
      x: 0,
      y: Number.POSITIVE_INFINITY,
      cellWidth: 8,
      cellHeight: 16,
      maxColumns: 3,
      color: [255, 255, 255],
    });
    drawPixelText(image, "ABC", {
      x: 0,
      y: 0,
      cellWidth: 8,
      cellHeight: 16,
      maxColumns: Number.NaN,
      color: [255, 255, 255],
    });
    expect(opaquePixelCount(image)).toBe(0);

    const fractional = createPixelCanvas({ width: 16, height: 16 });
    drawPixelText(fractional, "AA", {
      x: 0,
      y: 0,
      cellWidth: 8,
      cellHeight: 16,
      maxColumns: 1.5,
      color: [255, 255, 255],
    });
    const single = createPixelCanvas({ width: 16, height: 16 });
    drawPixelText(single, "A", {
      x: 0,
      y: 0,
      cellWidth: 8,
      cellHeight: 16,
      maxColumns: 1,
      color: [255, 255, 255],
    });
    expect(fractional.data).toEqual(single.data);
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

describe("pixel canvas geometry guards", () => {
  test("clamps non-finite dimensions in createPixelCanvas to 1x1", () => {
    const nanCanvas = createPixelCanvas({
      width: Number.NaN,
      height: Number.POSITIVE_INFINITY,
    });
    expect(nanCanvas.width).toBe(1);
    expect(nanCanvas.height).toBe(1);
    expect(nanCanvas.data.length).toBe(4);
  });

  test("ignores zero, negative, and non-finite rectangles in drawPixelRect", () => {
    const image = createPixelCanvas({ width: 8, height: 8 });
    drawPixelRect(image, {
      x: 1.5,
      y: 1.5,
      width: 0,
      height: 0,
      color: [255, 0, 0],
    });
    drawPixelRect(image, {
      x: 1.5,
      y: 1.5,
      width: -0.2,
      height: 2,
      color: [255, 0, 0],
    });
    drawPixelRect(image, {
      x: Number.NaN,
      y: 0,
      width: 4,
      height: 4,
      color: [255, 0, 0],
    });
    drawPixelRect(image, {
      x: 0,
      y: 0,
      width: Number.POSITIVE_INFINITY,
      height: 4,
      color: [255, 0, 0],
    });
    expect(opaquePixelCount(image)).toBe(0);
  });

  test("ignores non-finite offsets in blitPixelImage", () => {
    const dest = createPixelCanvas({ width: 4, height: 4 });
    const src = createPixelCanvas({
      width: 2,
      height: 2,
      background: [10, 20, 30],
    });
    blitPixelImage(dest, src, Number.NaN, 0);
    blitPixelImage(dest, src, 0, Number.NEGATIVE_INFINITY);
    expect(opaquePixelCount(dest)).toBe(0);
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
