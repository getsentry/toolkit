import { readFile } from "node:fs/promises";
import type { Plugin } from "esbuild";

/**
 * Files that use `_require()` for lazy imports. The `require-alias` plugin
 * rewrites `_require(` → `require(` in these so esbuild resolves them at
 * bundle time. In `db/sqlite`, both drivers stay external: `node:sqlite` is
 * a builtin, and `@sentry/cli-sqlite-wasm` is an optional dependency that
 * every bundle marks external.
 * `formatters/json` loads its generated parser only when --fields is parsed.
 * `formatters/highlight` loads cli-highlight only on the first code block.
 */
export const REQUIRE_ALIAS_FILTER =
  /(?:db[\\/](?:index|resilient|schema|sqlite)|formatters[\\/](?:highlight|json)|telemetry)\.ts$/;
const REQUIRE_ALIAS_RE = /\b_require\(/g;

/** Transform _require() → require() so esbuild resolves lazy relative requires. */
export const requireAliasPlugin: Plugin = {
  name: "require-alias",
  setup(b) {
    b.onLoad({ filter: REQUIRE_ALIAS_FILTER }, async (args) => {
      const source = await readFile(args.path, "utf-8");
      return {
        contents: source.replace(REQUIRE_ALIAS_RE, "require("),
        loader: args.path.endsWith(".tsx") ? "tsx" : "ts",
      };
    });
  },
};
