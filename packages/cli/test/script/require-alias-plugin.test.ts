/**
 * Every lazy `_require()` in the CLI sources goes through esbuild, and a
 * relative one that doesn't resolve fails the build. Otherwise the call
 * reaches the published bundle verbatim, and Turbopack fails `next build` on
 * a file the package doesn't ship (#3210).
 */

import { join } from "node:path";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { requireAliasPlugin } from "../../script/lib/require-alias-plugin.js";

const SRC = join(import.meta.dirname, "../../src");

/** Bundle `contents` as if it were a file in `src/lib/`. */
function bundleSource(contents: string) {
  return build({
    stdin: {
      contents,
      loader: "ts",
      resolveDir: join(SRC, "lib"),
      sourcefile: join(SRC, "lib/lazy-require-fixture.ts"),
    },
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    packages: "external",
    logLevel: "silent",
    plugins: [requireAliasPlugin],
  });
}

test("bundles a lazy _require() from any CLI source file", async () => {
  const { metafile } = await build({
    entryPoints: [join(SRC, "lib/custom-ca.ts")],
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    packages: "external",
    logLevel: "silent",
    plugins: [requireAliasPlugin],
  });

  // custom-ca.ts was never in a list of files to rewrite
  const customCa = Object.entries(metafile.inputs).find(([path]) =>
    path.endsWith("lib/custom-ca.ts"),
  )?.[1];
  expect(customCa?.imports).toContainEqual(
    expect.objectContaining({ kind: "require-call", path: "node:tls" }),
  );
});

test("fails on a relative require() of a missing file, even in a try block", async () => {
  await expect(
    bundleSource('try { require("./missing.js"); } catch {}'),
  ).rejects.toThrow('Could not resolve "./missing.js"');
});

test("accepts a relative require() of a file that exists", async () => {
  await expect(
    bundleSource('try { require("./ci.js"); } catch {}'),
  ).resolves.toBeDefined();
});
