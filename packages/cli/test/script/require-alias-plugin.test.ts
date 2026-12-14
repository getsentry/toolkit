/**
 * A lazy `_require("./x.js")` survives bundling verbatim unless the
 * `require-alias` plugin rewrites it, and the published package ships no such
 * file.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { REQUIRE_ALIAS_FILTER } from "../../script/lib/require-alias-plugin.js";

const SRC = join(import.meta.dirname, "../../src");

describe("require-alias plugin", () => {
  test("covers every file with a lazy relative _require()", () => {
    const uncovered = readdirSync(SRC, { recursive: true, encoding: "utf-8" })
      .filter((file) => file.endsWith(".ts"))
      .map((file) => join(SRC, file))
      .filter((path) =>
        /\b_require\(\s*["']\./.test(readFileSync(path, "utf-8")),
      )
      .filter((path) => !REQUIRE_ALIAS_FILTER.test(path));

    expect(uncovered).toEqual([]);
  });
});
