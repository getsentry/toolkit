import { describe, expect, test } from "vitest";
import { omitUndefined } from "../../src/lib/omit-undefined.js";

describe("omitUndefined", () => {
  test("drops undefined values and keeps every other value", () => {
    const result = omitUndefined({
      cursor: undefined,
      limit: 0,
      query: "",
      flag: false,
      parent: null,
    });

    expect(result).toEqual({ limit: 0, query: "", flag: false, parent: null });
    expect("cursor" in result).toBe(false);
  });

  test("preserves own __proto__ keys without changing the returned prototype", () => {
    const input = JSON.parse(
      '{"__proto__":{"custom":true},"keep":"ok"}',
    ) as Record<string, unknown>;
    input["drop"] = undefined;

    const result = omitUndefined(input) as Record<string, unknown>;

    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.hasOwn(result, "__proto__")).toBe(true);
    expect(result["__proto__"]).toEqual({ custom: true });
    expect(result["keep"]).toBe("ok");
    expect(Object.hasOwn(result, "drop")).toBe(false);
    expect("custom" in result).toBe(false);
  });

  test("returns a shallow copy without mutating input or copying inherited keys", () => {
    const proto = { inherited: "ignore" };
    const input = Object.assign(
      Object.create(proto) as Record<string, unknown>,
      {
        kept: 1,
        dropped: undefined,
      },
    );

    const result = omitUndefined(input) as Record<string, unknown>;

    expect(result).toEqual({ kept: 1 });
    expect(Object.hasOwn(result, "inherited")).toBe(false);
    expect(Object.hasOwn(input, "dropped")).toBe(true);
  });
});
