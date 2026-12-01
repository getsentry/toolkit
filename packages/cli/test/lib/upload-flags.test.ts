import { describe, expect, test } from "vitest";
import { ValidationError } from "../../src/lib/errors.js";
import { parseWaitSeconds, waitLimitMs } from "../../src/lib/upload-flags.js";

describe("parseWaitSeconds", () => {
  test.each<[string, number]>([
    ["", 300],
    ["600", 600],
    ["0", 0],
  ])("parseWaitSeconds(%o) is %d", (input, expected) => {
    expect(parseWaitSeconds(input)).toBe(expected);
  });

  test.each(["./dist", "-1", "1.5", "ten"])(
    "parseWaitSeconds rejects %o",
    (input) => {
      expect(() => parseWaitSeconds(input)).toThrow(ValidationError);
    },
  );
});

describe("waitLimitMs", () => {
  test.each<[number | string | undefined, number]>([
    [undefined, 300_000],
    [600, 600_000],
    ["600", 600_000],
    ["", 300_000],
    [0, Number.POSITIVE_INFINITY],
    ["0", Number.POSITIVE_INFINITY],
  ])("waitLimitMs(%o) is %d", (input, expected) => {
    expect(waitLimitMs(input)).toBe(expected);
  });
});
