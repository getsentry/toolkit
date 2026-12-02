import { describe, expect, test } from "vitest";
import {
  buildMetaColumns,
  formatCellValue,
} from "../../../src/lib/formatters/meta-table.js";

describe("formatCellValue", () => {
  test("returns em dash for null, undefined, and non-finite numbers across field types", () => {
    expect(formatCellValue(null)).toBe("—");
    expect(formatCellValue(undefined)).toBe("—");

    for (const nonFinite of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(formatCellValue(nonFinite)).toBe("—");
      expect(formatCellValue(nonFinite, "integer")).toBe("—");
      expect(formatCellValue(nonFinite, "duration", "millisecond")).toBe("—");
      expect(formatCellValue(nonFinite, "size", "byte")).toBe("—");
      expect(formatCellValue(nonFinite, "percentage")).toBe("—");
    }

    // Percentage scaling overflow also falls back to em dash instead of "∞%".
    expect(formatCellValue(1e308, "percentage")).toBe("—");
  });

  test("formats finite numeric, duration, size, percentage, and string values", () => {
    expect(formatCellValue(1234, "duration", "millisecond")).toBe("1,234ms");
    expect(formatCellValue(5_000_000, "size", "byte")).toBe("5MB");
    expect(formatCellValue(0.125, "percentage")).toBe("12.5%");
    expect(formatCellValue(42, "integer")).toBe("42");
    expect(formatCellValue("a|b\nc")).toBe("a\\|b c");
  });
});

describe("buildMetaColumns", () => {
  test("aligns numeric columns right and non-numeric columns left", () => {
    const columns = buildMetaColumns(
      ["transaction", "p95", "error_rate"],
      { transaction: "string", p95: "duration", error_rate: "percentage" },
      { p95: "millisecond" },
    );

    expect(columns.map((c) => c.header)).toEqual([
      "TRANSACTION",
      "P95",
      "ERROR_RATE",
    ]);
    expect(columns.map((c) => c.align)).toEqual(["left", "right", "right"]);
    expect(columns.map((c) => c.truncate)).toEqual([true, false, false]);

    const row = { transaction: "/api/users", p95: 250, error_rate: 0.05 };
    expect(columns.map((c) => c.value(row))).toEqual([
      "/api/users",
      "250ms",
      "5%",
    ]);
  });

  test("ignores inherited Object.prototype properties on metadata and row objects", () => {
    const columns = buildMetaColumns(
      ["toString", "constructor", "valueOf"],
      {},
      {},
    );

    for (const column of columns) {
      expect(column.align).toBe("left");
      expect(column.truncate).toBe(true);
      expect(column.value({})).toBe("—");
    }

    // Explicit own properties with those names are still read normally.
    const rowWithOwnProps = {
      toString: "custom-value",
      constructor: 12,
      valueOf: 0.5,
    };
    const typedColumns = buildMetaColumns(
      ["toString", "constructor", "valueOf"],
      { toString: "string", constructor: "duration", valueOf: "percentage" },
      { constructor: "millisecond" },
    );
    expect(typedColumns.map((c) => c.value(rowWithOwnProps))).toEqual([
      "custom-value",
      "12ms",
      "50%",
    ]);

    // Null-prototype row objects also work cleanly.
    const nullProtoRow = Object.assign(
      Object.create(null) as Record<string, unknown>,
      {
        toString: "null-proto-value",
      },
    );
    expect(typedColumns[0]?.value(nullProtoRow)).toBe("null-proto-value");
  });
});
