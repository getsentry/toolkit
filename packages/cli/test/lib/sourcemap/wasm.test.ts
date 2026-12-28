/**
 * Tests for WebAssembly discovery and build-id stamping in the `sourcemap`
 * commands. The command-level behaviour (what gets uploaded where) is covered
 * in `test/commands/sourcemap/upload.test.ts`.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ignore from "ignore";
import picomatch from "picomatch";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  discoverWasmModules,
  ensureWasmBuildIds,
  prepareWasmUploads,
} from "../../../src/lib/sourcemap/wasm.js";
import { byteVector, customSection, wasmModule } from "../wasm/helpers.js";

const MAP = JSON.stringify({
  version: 3,
  sources: [],
  names: [],
  mappings: "",
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sentry-sourcemap-wasm-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Write a module (and optionally its map) at `rel` under the test dir. */
async function writeModule(rel: string, withMap = true): Promise<string> {
  const path = join(dir, rel);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, wasmModule([]));
  if (withMap) {
    await writeFile(`${path}.map`, MAP);
  }
  return path;
}

describe("discoverWasmModules", () => {
  test("finds modules with a map next to them, in subdirectories too", async () => {
    const top = await writeModule("app.wasm");
    const nested = await writeModule("pkg/lib.wasm");
    await writeModule("no-map.wasm", false);

    const found = await discoverWasmModules(dir);

    expect(found.sort()).toEqual([nested, top].sort());
  });

  test("skips node_modules, like JavaScript discovery", async () => {
    await writeModule("node_modules/dep/dep.wasm");

    expect(await discoverWasmModules(dir)).toEqual([]);
  });

  test("honors ignore patterns", async () => {
    const kept = await writeModule("app.wasm");
    await writeModule("vendor/other.wasm");

    const found = await discoverWasmModules(dir, {
      ignoreMatcher: ignore().add("vendor/"),
    });

    expect(found).toEqual([kept]);
  });

  test("a glob target matches the module or its map", async () => {
    const byMap = await writeModule("a/app.wasm");
    await writeModule("b/app.wasm");

    const found = await discoverWasmModules(dir, {
      include: picomatch("a/*.map"),
    });

    expect(found).toEqual([byMap]);
  });
});

describe("ensureWasmBuildIds", () => {
  test("skips a file that is not a module, without failing the others", async () => {
    const good = await writeModule("good.wasm");
    const bad = join(dir, "bad.wasm");
    await writeFile(bad, "not wasm");

    const results = await ensureWasmBuildIds([bad, good]);

    expect(results[0]).toMatchObject({ path: bad, stamped: false });
    expect(results[0]?.skipped).toMatch(/not a valid WebAssembly module/);
    expect(results[1]).toEqual({ path: good, stamped: true });
    expect(await readFile(bad, "utf-8")).toBe("not wasm");
  });

  test("skips a module whose build id is too short for a debug id", async () => {
    const path = join(dir, "short.wasm");
    const module = wasmModule([
      customSection(
        "build_id",
        byteVector(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)),
      ),
    ]);
    await writeFile(path, module);

    const [result] = await ensureWasmBuildIds([path]);

    expect(result).toMatchObject({ path, stamped: false });
    expect(result?.skipped).toMatch(/8 bytes/);
    expect(await readFile(path)).toEqual(Buffer.from(module));
  });

  test("reports a missing file as skipped", async () => {
    const [result] = await ensureWasmBuildIds([join(dir, "gone.wasm")]);

    expect(result?.skipped).toMatch(/ENOENT/);
  });
});

describe("prepareWasmUploads", () => {
  test("pairs each stamped module with its map", async () => {
    const path = await writeModule("app.wasm");
    await ensureWasmBuildIds([path]);

    const { difs, prepared } = await prepareWasmUploads([path]);

    expect([...prepared]).toEqual([path]);
    expect(difs.map((d) => d.name)).toEqual(["app.wasm", "app.wasm.map"]);
    expect(difs[0]?.debugId).toBeDefined();
    expect(difs[1]?.debugId).toBe(difs[0]?.debugId);
  });

  test("leaves out a module without a build id", async () => {
    const path = await writeModule("app.wasm");

    const { difs, prepared } = await prepareWasmUploads([path]);

    expect(prepared.size).toBe(0);
    expect(difs).toEqual([]);
  });
});
