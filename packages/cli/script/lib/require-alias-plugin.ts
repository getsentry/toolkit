import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Plugin } from "esbuild";

const CLI_SRC = fileURLToPath(new URL("../../src/", import.meta.url));

/**
 * The CLI sources. ESM has no `require`, so a lazy import in them is
 * `_require()` from `createRequire(import.meta.url)`, which esbuild can't
 * follow. The `require-alias` plugin rewrites `_require(` → `require(` in
 * every one of them, so esbuild resolves and bundles each lazy import, and
 * `buildSplitBundle` gives each bundled module they require a lazy entry
 * point. In `db/sqlite`, both drivers stay external: `node:sqlite` is a
 * builtin, and `@sentry/cli-sqlite-wasm` is an optional dependency that
 * every bundle marks external.
 */
export const REQUIRE_ALIAS_FILTER = new RegExp(
  `^${CLI_SRC.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}.*\\.tsx?$`,
);
const REQUIRE_ALIAS_RE = /\b_require\(/g;
/** A relative module specifier. */
const RELATIVE_RE = /^\.\.?\//;
/** Marks the resolve call of the check below. */
const CHECKED = "require-alias-checked";

/**
 * Transform `_require()` → `require()` so esbuild resolves lazy requires,
 * and fail the build when a relative one doesn't resolve.
 */
export const requireAliasPlugin: Plugin = {
  name: "require-alias",
  setup(b) {
    b.onLoad({ filter: REQUIRE_ALIAS_FILTER }, async (args) => {
      const source = await readFile(args.path, "utf-8");
      if (!source.includes("_require(")) {
        return undefined;
      }
      return {
        contents: source.replace(REQUIRE_ALIAS_RE, "require("),
        loader: args.path.endsWith(".tsx") ? "tsx" : "ts",
      };
    });

    // esbuild leaves a require() in a try block unresolved, without an
    // error, when its file is missing. The bundle then ships a require of a
    // file the package lacks, which a host bundler such as Turbopack fails
    // to resolve (#3210). A resolve call from a plugin, this one or the
    // split build's lazy-require plugin, carries pluginData and is skipped,
    // so the two don't resolve each other's calls forever.
    b.onResolve({ filter: RELATIVE_RE }, async (args) => {
      if (
        args.kind !== "require-call" ||
        args.pluginData !== undefined ||
        !REQUIRE_ALIAS_FILTER.test(args.importer)
      ) {
        return undefined;
      }
      const { errors } = await b.resolve(args.path, {
        kind: args.kind,
        importer: args.importer,
        resolveDir: args.resolveDir,
        pluginData: CHECKED,
      });
      return errors.length > 0 ? { errors } : undefined;
    });
  },
};
