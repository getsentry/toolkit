/**
 * Tests for stripping prefixes from sourcemap `sources`, based on sentry-cli's
 * `--strip-prefix` / `--strip-common-prefix` (rust-sourcemap's
 * `strip_prefixes` and `find_common_prefix`).
 */

import { describe, expect, test } from "vitest";
import {
  type SourcesStrip,
  stripSourcemapSources,
} from "../../../src/lib/sourcemap/strip-sources.js";

/** Strip `map` and return the parsed result, or `undefined` if unchanged. */
function strip(
  map: object,
  how: SourcesStrip,
): { sources?: unknown } | undefined {
  const out = stripSourcemapSources(JSON.stringify(map), how);
  return out === undefined ? undefined : JSON.parse(out);
}

describe("stripSourcemapSources with a prefix", () => {
  test("strips a Wrangler-style ../ prefix", () => {
    const map = {
      version: 3,
      sources: ["../src/index.ts", "../node_modules/hono/dist/index.js"],
      mappings: "AAAA",
    };
    expect(strip(map, { prefixes: [".."] })?.sources).toEqual([
      "src/index.ts",
      "node_modules/hono/dist/index.js",
    ]);
  });

  test("strips only at a directory boundary", () => {
    const map = { version: 3, sources: ["build/a.js", "builder/b.js"] };
    expect(strip(map, { prefixes: ["build"] })?.sources).toEqual([
      "a.js",
      "builder/b.js",
    ]);
  });

  test("strips the first matching prefix only", () => {
    const map = {
      version: 3,
      sources: ["../src/a.ts", "webpack://app/src/b.ts", "../../c.ts", "d.ts"],
    };
    expect(
      strip(map, { prefixes: ["webpack://app", "..", "../.."] })?.sources,
    ).toEqual(["src/a.ts", "src/b.ts", "../c.ts", "d.ts"]);
  });

  test("tries the common prefix after the explicit prefixes", () => {
    const map = {
      version: 3,
      sources: ["../src/a.ts", "/home/ci/app/a.ts", "/home/ci/app/lib/b.ts"],
    };
    expect(strip(map, { prefixes: [".."], common: true })?.sources).toEqual([
      "src/a.ts",
      "a.ts",
      "lib/b.ts",
    ]);
  });

  test("leaves sources that do not start with the prefix", () => {
    const map = { version: 3, sources: ["src/a.ts", null] };
    expect(strip(map, { prefixes: ["dist/../"] })).toBeUndefined();
  });

  test("folds sourceRoot into sources before stripping", () => {
    const map = {
      version: 3,
      sourceRoot: "/app/",
      sources: ["src/a.ts", "/abs/b.ts", "https://example.com/c.js"],
    };
    const out = strip(map, { prefixes: ["/app"] });
    expect(out?.sources).toEqual([
      "src/a.ts",
      "/abs/b.ts",
      "https://example.com/c.js",
    ]);
    expect(out).not.toHaveProperty("sourceRoot");
  });

  test("does not prepend sourceRoot to Windows drive paths", () => {
    const map = {
      version: 3,
      sourceRoot: "/root",
      sources: ["C:\\work\\a.ts", "C:/work/lib/b.ts", "src/c.ts"],
    };
    expect(strip(map, { prefixes: ["C:/work"] })?.sources).toEqual([
      "a.ts",
      "lib/b.ts",
      "/root/src/c.ts",
    ]);
    const common = { ...map, sources: ["C:/work/a.ts", "C:/work/lib/b.ts"] };
    expect(strip(common, { common: true })?.sources).toEqual([
      "a.ts",
      "lib/b.ts",
    ]);
  });

  test("strips sources in every index map section", () => {
    const map = {
      version: 3,
      sections: [
        { offset: { line: 0, column: 0 }, map: { sources: ["../src/a.ts"] } },
        { offset: { line: 9, column: 0 }, map: { sources: ["../src/b.ts"] } },
      ],
    };
    const out = strip(map, { prefixes: ["../"] }) as {
      sections: { map: { sources: string[] } }[];
    };
    expect(out.sections.map((s) => s.map.sources)).toEqual([
      ["src/a.ts"],
      ["src/b.ts"],
    ]);
  });

  test("turns backslashes into / before stripping", () => {
    const map = { version: 3, sources: ["C:\\work\\app\\a.ts", "b\\c.ts"] };
    expect(strip(map, { prefixes: ["C:/work"] })?.sources).toEqual([
      "app/a.ts",
      "b/c.ts",
    ]);
  });

  test("returns undefined for text that is not JSON", () => {
    expect(
      stripSourcemapSources("not json", { prefixes: ["a"] }),
    ).toBeUndefined();
  });
});

describe("stripSourcemapSources with common: true", () => {
  test("strips the common directory of absolute sources", () => {
    const map = {
      version: 3,
      sources: ["/home/ci/app/src/a.ts", "/home/ci/app/src/b/c.ts", "rel.ts"],
    };
    expect(strip(map, { common: true })?.sources).toEqual([
      "a.ts",
      "b/c.ts",
      "rel.ts",
    ]);
  });

  test("stops at a directory boundary", () => {
    const map = { version: 3, sources: ["/app/bc.ts", "/app/bd.ts"] };
    expect(strip(map, { common: true })?.sources).toEqual(["bc.ts", "bd.ts"]);
  });

  test("handles Windows drive paths", () => {
    const map = { version: 3, sources: ["C:/work/app/a.ts", "C:/work/b.ts"] };
    expect(strip(map, { common: true })?.sources).toEqual(["app/a.ts", "b.ts"]);
  });

  test("strips the directory of a single absolute source", () => {
    const map = { version: 3, sources: ["/home/ci/app/src/a.ts", "rel.ts"] };
    expect(strip(map, { common: true })?.sources).toEqual(["a.ts", "rel.ts"]);
  });

  test("handles backslash Windows paths", () => {
    const map = {
      version: 3,
      sources: ["C:\\work\\app\\a.ts", "C:\\work\\app\\lib\\b.ts"],
    };
    expect(strip(map, { common: true })?.sources).toEqual(["a.ts", "lib/b.ts"]);
  });

  test("ignores relative sources and a bare / prefix", () => {
    expect(
      strip(
        { version: 3, sources: ["../src/a.ts", "../src/b.ts"] },
        {
          common: true,
        },
      ),
    ).toBeUndefined();
    expect(
      strip({ version: 3, sources: ["/a.ts", "/b.ts"] }, { common: true }),
    ).toBeUndefined();
  });

  test("computes a regular map's prefix before applying sourceRoot", () => {
    const map = { version: 3, sourceRoot: "/app", sources: ["a.ts", "b.ts"] };
    const out = strip(map, { common: true });
    expect(out?.sources).toEqual(["/app/a.ts", "/app/b.ts"]);
    expect(out).not.toHaveProperty("sourceRoot");
  });

  test("computes one prefix across all index map sections", () => {
    const map = {
      version: 3,
      sections: [
        { offset: { line: 0, column: 0 }, map: { sources: ["/app/src/a.ts"] } },
        {
          offset: { line: 9, column: 0 },
          map: { sourceRoot: "/app/lib", sources: ["b.ts"] },
        },
      ],
    };
    const out = strip(map, { common: true }) as {
      sections: { map: { sources: string[] } }[];
    };
    expect(out.sections.map((s) => s.map.sources)).toEqual([
      ["src/a.ts"],
      ["lib/b.ts"],
    ]);
  });
});
