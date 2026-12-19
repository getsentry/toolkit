/**
 * The release registry's platforms when this CLI was built: the fallback when
 * the registry can't be reached, and the list shell completion offers.
 * `script/generate-platform-snapshot.ts` fetches them at build time.
 */

import snapshot from "../generated/platform-snapshot.json" with { type: "json" };
import { OTHER_PLATFORM, type RegistryPlatform } from "./platforms.js";

export const PLATFORM_SNAPSHOT: readonly RegistryPlatform[] = snapshot;

/** Platform identifiers of {@link PLATFORM_SNAPSHOT}, with `other`. */
export const SNAPSHOT_PLATFORM_IDS: readonly string[] = [
  ...PLATFORM_SNAPSHOT,
  OTHER_PLATFORM,
]
  .map((info) => info.platform)
  .sort();
