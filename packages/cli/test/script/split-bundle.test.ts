/**
 * A split build stays usable when another bundler inlines it, the way an
 * application that bundles the `sentry` library does. Every lazy `require()`
 * must be a literal call that the host bundler can follow: through
 * esbuild's `__require` shim, it resolved `./lazy-<name>.cjs` next to the
 * host's bundle (CLI-6AE).
 */

import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildSplitBundle } from "../../script/lib/split-bundle.js";

const IMPORTER_RE = /main\.ts$/;

describe("buildSplitBundle lazy requires", () => {
  let dir: string;
  let dist: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "split-bundle-test-"));
    dist = join(dir, "dist");
    await writeFile(
      join(dir, "main.ts"),
      'export function load(): number {\n  return require("./dep.ts").value;\n}\n',
    );
    await writeFile(join(dir, "dep.ts"), "export const value = 42;\n");
    await buildSplitBundle({
      entryPoints: { main: join(dir, "main.ts") },
      outdir: dist,
      lazyRequireImporters: IMPORTER_RE,
      options: {
        bundle: true,
        minify: true,
        sourcemap: true,
        platform: "node",
        target: "node18",
        logLevel: "silent",
      },
    });
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("puts the lazily required module in its own file", async () => {
    expect(await readdir(dist)).toContain("lazy-dep.cjs");
    const { load } = createRequire(import.meta.url)(join(dist, "main.cjs"));
    expect(load()).toBe(42);
  });

  test("works when a host bundler inlines the build", async () => {
    const host = join(dir, "host.mjs");
    await build({
      stdin: {
        contents: `import { load } from ${JSON.stringify(join(dist, "main.cjs"))};\nconsole.log(load());\n`,
        resolveDir: dir,
      },
      bundle: true,
      platform: "node",
      format: "esm",
      // The usual shim of a host that bundles CommonJS into an ES module
      banner: {
        js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
      },
      outfile: host,
      logLevel: "silent",
    });

    const output = execFileSync(process.execPath, [host], {
      encoding: "utf-8",
      timeout: 15_000,
    });
    expect(output.trim()).toBe("42");
  });
});
