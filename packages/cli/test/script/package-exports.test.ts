import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import pkg from "../../package.json";

/** The JavaScript files of a build: entry points and chunks. */
const JS_OUTPUT_RE = /\.[cm]js$/;

/**
 * Guards the dual-package (ESM + CJS) contract of the published `sentry`
 * library. The bundler-plugin SDK and other ESM consumers import the default
 * export; a regression to a CJS-only `exports` map silently breaks them
 * (`createSentrySDK is not a function`) even though unit tests still pass.
 */
describe("package.json exports (dual ESM/CJS)", () => {
  const root = new URL("../../", import.meta.url);
  const resolve = (rel: string) => fileURLToPath(new URL(rel, root));

  test("declares both import and require conditions with matching types", () => {
    const dot = pkg.exports["."] as {
      import?: { types?: string; default?: string };
      require?: { types?: string; default?: string };
    };

    expect(dot.import?.default).toBe("./dist/index.mjs");
    expect(dot.import?.types).toBe("./dist/index.d.mts");
    expect(dot.require?.default).toBe("./dist/index.cjs");
    expect(dot.require?.types).toBe("./dist/index.d.cts");
  });

  test("ships every chunk, the ESM wrapper, and the type declarations", () => {
    // The bundle is code-split: an entry point requires its chunks
    // (`dist/chunk-*.cjs`, `dist/lazy-*.cjs`)
    for (const f of [
      "dist/*.mjs",
      "dist/*.cjs",
      "dist/index.d.mts",
      "dist/index.d.cts",
    ]) {
      expect(pkg.files).toContain(f);
    }
  });

  // Only meaningful after a build; skipped in a clean checkout where dist/ is absent.
  const built = existsSync(resolve("dist/index.mjs"));

  test.runIf(built)("the package contains every chunk and no sourcemap", () => {
    const [packed] = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
        cwd: resolve("."),
        encoding: "utf-8",
        timeout: 60_000,
      }),
    ) as [{ files: { path: string }[] }];
    const files = packed.files.map((file) => file.path);
    const chunks = readdirSync(resolve("dist"))
      .filter((name) => JS_OUTPUT_RE.test(name))
      .map((name) => `dist/${name}`);

    expect(chunks.length).toBeGreaterThan(10);
    expect(files).toEqual(expect.arrayContaining(chunks));
    expect(files.filter((path) => path.endsWith(".map"))).toEqual([]);
  });
  test.runIf(built)(
    "built ESM entry re-exports the CJS entry, with createSentrySDK as default",
    () => {
      // Load the built bundle in Node, outside Vitest's source-map transformer.
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          [
            "import assert from 'node:assert/strict';",
            "import { createRequire } from 'node:module';",
            "const esm = await import(process.argv[1]);",
            "const cjs = createRequire(import.meta.url)(process.argv[2]);",
            "assert.equal(esm.default, cjs.createSentrySDK);",
            "const names = Object.keys(esm).filter((name) => name !== 'module.exports');",
            "assert.deepEqual(names.sort(), Object.keys(cjs).sort());",
            "for (const name of names) if (name !== 'default') assert.equal(esm[name], cjs[name], name);",
          ].join(" "),
          resolve("dist/index.mjs"),
          resolve("dist/index.cjs"),
        ],
        { timeout: 15_000 },
      );
    },
  );

  test.runIf(built)("the library is built once, as CommonJS", () => {
    const esmFiles = readdirSync(resolve("dist")).filter((name) =>
      name.endsWith(".mjs"),
    );
    expect(esmFiles).toEqual(["index.mjs"]);
  });

  test.runIf(built)("built CJS entry exposes createSentrySDK", () => {
    const mod = require(resolve("dist/index.cjs"));
    expect(typeof mod.createSentrySDK).toBe("function");
    expect(typeof mod.default).toBe("function");
  });
});
