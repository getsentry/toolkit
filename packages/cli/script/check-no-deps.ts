/**
 * Check for Runtime Dependencies
 *
 * Ensures package.json has no `dependencies` field. All packages must be
 * listed under `devDependencies` and bundled at build time via esbuild
 * (npm bundle) or fossilize (standalone binary). This keeps the published
 * package at zero install-time dependencies.
 *
 * The one exception is the optional `@sentry/cli-sqlite-wasm`: the WASM
 * SQLite driver for Node.js < 22.15, which npm skips on newer Node.js (see
 * src/lib/db/sqlite.ts). It must be the only optional dependency, pinned to
 * the version in packages/cli-sqlite-wasm, which is published before the CLI
 * release that depends on it. That version is the node-sqlite3-wasm version
 * the package pins.
 *
 * Usage:
 *   pnpm ts script/check-no-deps.ts
 *
 * Exit codes:
 *   0 - No runtime dependencies found
 *   1 - Runtime dependencies detected
 */

import { readFile } from "node:fs/promises";
import { WASM_DRIVER_PACKAGE } from "../src/lib/db/sqlite.js";
import { logger } from "../src/lib/logger.js";

type Manifest = {
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

async function readManifest(path: string): Promise<Manifest> {
  return JSON.parse(await readFile(path, "utf-8"));
}

const pkg = await readManifest("package.json");
const wasmDriver = await readManifest("../cli-sqlite-wasm/package.json");

const wasmDriverDeps = JSON.stringify(wasmDriver.dependencies ?? {});
const expectedWasmDriverDeps = JSON.stringify({
  "node-sqlite3-wasm": wasmDriver.version,
});

const deps = Object.keys(pkg.dependencies ?? {});
const optionalDeps = JSON.stringify(pkg.optionalDependencies ?? {});
const expectedOptionalDeps = JSON.stringify({
  [WASM_DRIVER_PACKAGE]: wasmDriver.version,
});

if (deps.length > 0) {
  logger.error(
    [
      "Found runtime dependencies in package.json:",
      "",
      ...deps.map((dep) => `  - ${dep}: ${pkg.dependencies?.[dep]}`),
      "",
      "All packages must be in devDependencies and bundled at build time.",
      "Move these to devDependencies: pnpm remove <pkg> && pnpm add -D <pkg>",
    ].join("\n"),
  );
  process.exit(1);
}

if (optionalDeps !== expectedOptionalDeps) {
  logger.error(
    [
      `package.json optionalDependencies must be exactly ${expectedOptionalDeps}, found ${optionalDeps}.`,
      "",
      `${WASM_DRIVER_PACKAGE} is the only exception to the no-runtime-dependencies rule,`,
      "pinned to the version in packages/cli-sqlite-wasm/package.json.",
    ].join("\n"),
  );
  process.exit(1);
}

if (wasmDriverDeps !== expectedWasmDriverDeps) {
  logger.error(
    `packages/cli-sqlite-wasm/package.json dependencies must be exactly ${expectedWasmDriverDeps}, found ${wasmDriverDeps}: its version is the node-sqlite3-wasm version it pins.`,
  );
  process.exit(1);
}

logger.success("No runtime dependencies in package.json");
