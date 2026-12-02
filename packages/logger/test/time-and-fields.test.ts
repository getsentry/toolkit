import { describe, expect, test } from "vitest";
import { recordFields } from "../src/fields.js";
import {
  fancyReporter,
  formatLocalTime,
  jsonReporter,
  type LogRecord,
  logfmtReporter,
} from "../src/index.js";

function makeRecord(date: Date): LogRecord {
  return {
    date,
    args: ["hello"],
    type: "info",
    level: 3,
    tag: "sync",
    attributes: {},
  };
}

describe("recordFields and structured reporters with invalid dates", () => {
  test("returns Invalid Date without throwing or corrupting the isoTime second cache", () => {
    const validFirst = new Date("2025-03-10T12:34:56.007Z");
    const validSameSecond = new Date("2025-03-10T12:34:56.890Z");
    const invalid = new Date(Number.NaN);

    expect(recordFields(makeRecord(validFirst))["time"]).toBe(
      "2025-03-10T12:34:56.007Z",
    );
    expect(recordFields(makeRecord(invalid))["time"]).toBe("Invalid Date");
    // Cache must still yield the exact timestamp for the cached second.
    expect(recordFields(makeRecord(validSameSecond))["time"]).toBe(
      "2025-03-10T12:34:56.890Z",
    );
  });

  test("jsonReporter and logfmtReporter handle invalid dates without throwing", () => {
    const jsonChunks: string[] = [];
    const logfmtChunks: string[] = [];
    const invalidRecord = makeRecord(new Date(Number.NaN));

    jsonReporter({ stream: { write: (c) => jsonChunks.push(c) } }).log(
      invalidRecord,
    );
    logfmtReporter({ stream: { write: (c) => logfmtChunks.push(c) } }).log(
      invalidRecord,
    );

    expect(JSON.parse(jsonChunks.join(""))["time"]).toBe("Invalid Date");
    expect(logfmtChunks.join("")).toContain('time="Invalid Date"');
  });
});

describe("fancyReporter and formatLocalTime edge guards", () => {
  test("formatLocalTime returns placeholder on invalid Date", () => {
    expect(formatLocalTime(new Date(Number.NaN))).toBe("--:--:--");
  });

  test("fancyReporter ignores non-finite stream.columns instead of throwing RangeError", () => {
    const chunks: string[] = [];
    const reporter = fancyReporter({
      env: () => ({}),
      stream: {
        write: (c) => chunks.push(c),
        columns: Number.POSITIVE_INFINITY,
      },
    });

    reporter.log(makeRecord(new Date("2025-03-10T12:34:56.000Z")));
    expect(chunks.join("")).toContain("hello");
  });
});
