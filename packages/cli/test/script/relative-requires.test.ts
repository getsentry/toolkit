/**
 * The npm bundle fails to build when it loads a relative module it doesn't
 * ship: Turbopack failed `next build` on `require("./index.js")` (#3210).
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { assertRelativeModulesShipped } from "../../script/lib/relative-requires.js";

let dist: string;

beforeEach(async () => {
  dist = await mkdtemp(join(tmpdir(), "relative-requires-test-"));
});

afterEach(async () => {
  await rm(dist, { recursive: true, force: true });
});

test("accepts relative modules that ship next to the bundle", async () => {
  await writeFile(
    join(dist, "index.cjs"),
    'require("./chunk-A.cjs");(0,s.a)("./lazy-ci.cjs");',
  );
  await writeFile(join(dist, "chunk-A.cjs"), "");
  await writeFile(join(dist, "lazy-ci.cjs"), "");

  await expect(assertRelativeModulesShipped(dist)).resolves.toBeUndefined();
});

test("reports a minified lazy require of a module the bundle lacks", async () => {
  await writeFile(
    join(dist, "chunk-B.cjs"),
    'function ut(){try{let{getDbPath:e}=ft("./index.js");return e()}catch{}}',
  );
  await writeFile(join(dist, "index.mjs"), 'import("./missing.mjs")');

  const error = await assertRelativeModulesShipped(dist).catch(
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toContain("chunk-B.cjs: ./index.js");
  expect((error as Error).message).toContain("index.mjs: ./missing.mjs");
});

test("ignores relative paths that are not module loads", async () => {
  await writeFile(
    join(dist, "index.cjs"),
    'new URL("./vendor/symbolic_bg.wasm.br",u);p.startsWith("./");',
  );

  await expect(assertRelativeModulesShipped(dist)).resolves.toBeUndefined();
});
