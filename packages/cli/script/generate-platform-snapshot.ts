/**
 * Snapshot the Release Registry's Platforms
 *
 * Fetches the release registry's `/platforms` list into
 * `src/generated/platform-snapshot.json`. The CLI reads the live list at
 * runtime; the snapshot is its fallback when the registry can't be reached,
 * and the list shell completion offers.
 *
 * Usage:   pnpm ts script/generate.ts platform-snapshot
 * Output:  src/generated/platform-snapshot.json
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseRegistryPlatforms,
  RELEASE_REGISTRY_URL,
} from "../src/lib/registry-platforms.js";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_PATH = join(
  PACKAGE_ROOT,
  "src",
  "generated",
  "platform-snapshot.json",
);
const FETCH_TIMEOUT_MS = 30_000;

/** Write `src/generated/platform-snapshot.json` from the live registry. */
export async function emit(): Promise<void> {
  const url = `${RELEASE_REGISTRY_URL}/platforms`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`${url} responded with ${response.status}`);
  }
  const platforms = parseRegistryPlatforms(await response.json());
  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, `${JSON.stringify(platforms, null, 2)}\n`);
}
