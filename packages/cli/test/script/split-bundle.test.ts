/**
 * A split build stays usable when another bundler inlines it, the way an
 * application that bundles the `sentry` library does. Every lazy `require()`
 * must be a literal call that the host bundler can follow: through
 * esbuild's `__require` shim, it resolved `./lazy-<name>.cjs` next to the
 * host's bundle (CLI-6AE).
 */

import { execFileSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { build, type Plugin } from "esbuild";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildSplitBundle } from "../../script/lib/split-bundle.js";
import { zodEnglishLocalesPlugin } from "../../script/lib/zod-locales-plugin.js";
import { textImportPlugin } from "../../script/text-import-plugin.js";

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

describe("buildSplitBundle reproducibility", () => {
  let dir: string;
  let checkout: string;

  beforeAll(async () => {
    dir = await realpath(
      await mkdtemp(join(tmpdir(), "split-bundle-reproducibility-")),
    );
    checkout = join(dir, "checkout");
    const zod = join(checkout, "node_modules", "zod");
    await mkdir(join(zod, "locales"), { recursive: true });
    await mkdir(join(checkout, "a"));
    await mkdir(join(checkout, "b"));
    const files = {
      "main.ts": `import text from "./input.txt" with { type: "text" };
import { en } from "./node_modules/zod/index.js";
export const loadA = () => [text, en, require("./a/dep.ts").value];
`,
      "other.ts": 'export const loadB = () => require("./b/dep.ts").value;\n',
      "a/dep.ts": "export const value = 42;\n",
      "b/dep.ts": "export const value = 43;\n",
      "input.txt": "example content",
      "node_modules/zod/index.js": 'export { en } from "./locales/index.js";\n',
      "node_modules/zod/locales/index.js":
        'export { default as en } from "./en.js";\n',
      "node_modules/zod/locales/en.js": 'export default "english";\n',
    };
    await Promise.all(
      Object.entries(files).map(([file, source]) =>
        writeFile(join(checkout, file), source),
      ),
    );
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function bundle(root: string, plugins: Plugin[] = []) {
    await buildSplitBundle({
      entryPoints: { main: "./main.ts", other: "./other.ts" },
      outdir: "./dist",
      lazyRequireImporters: /(?:main|other)\.ts$/,
      options: {
        absWorkingDir: root,
        minify: true,
        platform: "node",
        sourcemap: true,
        logLevel: "silent",
        plugins: [...plugins, textImportPlugin, zodEnglishLocalesPlugin],
      },
    });
    const outdir = join(root, "dist");
    return Object.fromEntries(
      await Promise.all(
        (await readdir(outdir)).map(async (file) => [
          file,
          await readFile(join(outdir, file), "utf8"),
        ]),
      ),
    );
  }

  test("produces identical chunks and sourcemaps from different checkout paths", async () => {
    const other = join(dir, "another-checkout");
    await cp(checkout, other, {
      recursive: true,
      filter: (path) => path !== join(checkout, "dist"),
    });

    const original = await bundle(checkout);
    expect(await bundle(other)).toEqual(original);
    expect(Object.keys(original)).toContain("lazy-dep.cjs.map");
    const require = createRequire(import.meta.url);
    expect(require(join(other, "dist/main.cjs")).loadA()).toEqual([
      "example content",
      "english",
      42,
    ]);
    expect(require(join(other, "dist/other.cjs")).loadB()).toBe(43);
  });

  test("assigns colliding lazy entry names independently of resolution order", async () => {
    function delayDependency(name: "a" | "b"): Plugin {
      return {
        name: "delay-dependency",
        setup(pluginBuild) {
          pluginBuild.onResolve(
            { filter: /\/[ab]\/dep\.ts$/ },
            async (args) => {
              if (args.path === `./${name}/dep.ts`) {
                await setTimeout(30);
              }
            },
          );
        },
      };
    }

    const first = await bundle(checkout, [delayDependency("a")]);
    expect(await bundle(checkout, [delayDependency("b")])).toEqual(first);
  });
});
