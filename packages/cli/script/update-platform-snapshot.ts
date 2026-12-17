/**
 * Refresh the Bundled Platform Snapshot
 *
 * Writes the release registry's `/platforms` list to
 * `src/lib/platform-snapshot.json`, which the CLI uses when the registry
 * can't be reached and for shell completion.
 *
 * Usage:
 *   pnpm run update:platform-snapshot            # from the live registry
 *   pnpm run update:platform-snapshot <base-url> # from another registry, such as a local one
 */

import { writeFile } from "node:fs/promises";
import { logger } from "../src/lib/logger.js";
import {
  parseRegistryPlatforms,
  RELEASE_REGISTRY_URL,
} from "../src/lib/release-registry.js";

const SNAPSHOT_PATH = "src/lib/platform-snapshot.json";

const baseUrl = process.argv[2] ?? RELEASE_REGISTRY_URL;
const response = await fetch(`${baseUrl}/platforms`);
if (!response.ok) {
  throw new Error(`${baseUrl}/platforms responded with ${response.status}`);
}
const platforms = parseRegistryPlatforms(await response.json());
await writeFile(SNAPSHOT_PATH, `${JSON.stringify(platforms, null, 2)}\n`);
logger.info(`Wrote ${platforms.length} platforms to ${SNAPSHOT_PATH}`);
