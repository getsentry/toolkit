import { describe, expect, test } from "vitest";
import { ValidationError } from "../../src/lib/errors.js";
import {
  parseWaitSeconds,
  resolveUploadWait,
  splitListFlag,
  waitLimitMs,
} from "../../src/lib/upload-flags.js";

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

describe("resolveUploadWait", () => {
  test.each<
    [
      string,
      NodeJS.ProcessEnv,
      { wait?: number; "no-wait"?: boolean },
      boolean,
      number,
    ]
  >([
    ["outside CI", {}, {}, false, 300_000],
    ["in CI", { CI: "true" }, {}, true, 300_000],
    [
      "in CI with --no-wait",
      { CI: "true" },
      { "no-wait": true },
      false,
      300_000,
    ],
    ["outside CI with --wait=600", {}, { wait: 600 }, true, 600_000],
  ])("%s", (_name, env, flags, wait, maxWaitMs) => {
    expect(resolveUploadWait(flags, env)).toEqual({ wait, maxWaitMs });
  });

  test("rejects --wait with --no-wait", () => {
    expect(() => resolveUploadWait({ wait: 300, "no-wait": true }, {})).toThrow(
      ValidationError,
    );
  });
});

describe("splitListFlag", () => {
  test.each<[readonly string[] | undefined, string[] | undefined]>([
    [undefined, undefined],
    [[".js"], [".js"]],
    [
      [".js", ".mjs"],
      [".js", ".mjs"],
    ],
    [
      [".js, .mjs", ".cjs"],
      [".js", ".mjs", ".cjs"],
    ],
  ])("splitListFlag(%o) is %o", (values, expected) => {
    expect(splitListFlag(values)).toEqual(expected);
  });
});
