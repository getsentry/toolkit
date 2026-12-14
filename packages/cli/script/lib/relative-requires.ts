/**
 * Check that every relative module a bundle loads ships next to it.
 *
 * A lazy `createRequire(import.meta.url)("./x.js")` that no build plugin
 * rewrites reaches the bundle verbatim. Node throws at runtime, and a host
 * bundler that traces the package, such as Turbopack, fails to resolve it
 * (getsentry/toolkit#3210). Any build step can cause that, so this checks
 * the output instead of each step.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** The JavaScript files of a bundle. */
const JS_OUTPUT_RE = /\.[cm]js$/;

/**
 * A call whose only argument is a relative path to a module file, such as
 * `require("./chunk-ABC.cjs")` or a minified `e("./index.js")`.
 */
const RELATIVE_MODULE_CALL_RE =
  /\(\s*(["'])(\.\.?\/[^"'\n]+\.(?:[cm]?js|json))\1\s*\)/g;

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isFile() ?? false;
}

/** Throw if a `.cjs` or `.mjs` file in `dir` loads a relative module that `dir` lacks. */
export async function assertRelativeModulesShipped(dir: string): Promise<void> {
  const files = (await readdir(dir)).filter((name) => JS_OUTPUT_RE.test(name));
  const perFile = await Promise.all(
    files.map(async (name) => {
      const content = await readFile(join(dir, name), "utf-8");
      const specifiers = new Set(
        Array.from(
          content.matchAll(RELATIVE_MODULE_CALL_RE),
          (m) => m[2] as string,
        ),
      );
      const lines = await Promise.all(
        [...specifiers].map(async (specifier) =>
          (await isFile(join(dir, specifier)))
            ? undefined
            : `  ${name}: ${specifier}`,
        ),
      );
      return lines.filter((line) => line !== undefined);
    }),
  );
  const missing = perFile.flat();
  if (missing.length > 0) {
    throw new Error(
      `The bundle loads relative modules it doesn't ship. Is a lazy _require() missing from REQUIRE_ALIAS_FILTER?\n${missing.join("\n")}`,
    );
  }
}
