/**
 * Tests for the esbuild plugin that bundles the `require()` calls inside
 * `simple-plist`'s UMD factories.
 *
 * Bundles `xcode` (which the Apple and React Native wizards import) the way
 * the CLI does, writes it outside any `node_modules`, and loads it, as the
 * npm package and the single-file binary do.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { afterAll, describe, expect, test } from "vitest";
import { umdRequirePlugin } from "../../script/lib/umd-require-plugin.js";

const require = createRequire(import.meta.url);
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");

const outDir = mkdtempSync(join(tmpdir(), "umd-require-"));
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

/** Bundle `require("xcode")` with `plugins` and return the output path. */
async function bundleXcode(
  name: string,
  plugins: Plugin[],
): Promise<{ file: string; inputs: string[] }> {
  const result = await build({
    stdin: {
      contents: 'module.exports = require("xcode");',
      resolveDir: CLI_DIR,
      loader: "js",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    metafile: true,
    logLevel: "silent",
    plugins,
  });
  const file = join(outDir, `${name}.cjs`);
  writeFileSync(file, result.outputFiles[0]?.text ?? "");
  return { file, inputs: Object.keys(result.metafile.inputs) };
}

describe("umdRequirePlugin", () => {
  test("bundles simple-plist's dependencies, so xcode loads standalone", async () => {
    const { file, inputs } = await bundleXcode("with-plugin", [
      umdRequirePlugin,
    ]);

    expect(inputs.some((input) => input.includes("bplist-creator"))).toBe(true);
    expect(inputs.some((input) => input.includes("bplist-parser"))).toBe(true);
    const xcode = require(file) as { project: unknown };
    expect(typeof xcode.project).toBe("function");
  });

  test("without it, xcode fails to load standalone", async () => {
    const { file } = await bundleXcode("without-plugin", []);

    expect(() => require(file)).toThrow(/Cannot find module/);
  });
});
