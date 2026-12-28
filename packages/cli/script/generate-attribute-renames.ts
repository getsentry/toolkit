/**
 * Generate the Attribute Renames That Local Applies to OTLP Telemetry
 *
 * Relay moves or copies deprecated span and log attributes to the names that
 * `sentry-conventions` replaced them with (`normalize_attribute_names`).
 * `sentry local` does the same for OTLP spans and logs. The table it needs is
 * a small slice of `ATTRIBUTE_METADATA` from `@sentry/conventions`, whose
 * full metadata (descriptions, examples, changelogs) would add about 480 KB
 * to the CLI bundle, so this step keeps only the deprecations that rename.
 *
 * Usage:   pnpm ts script/generate.ts attribute-renames
 * Output:  src/generated/attribute-renames.json
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ATTRIBUTE_METADATA } from "@sentry/conventions/attributes";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_PATH = join(
  PACKAGE_ROOT,
  "src",
  "generated",
  "attribute-renames.json",
);

/**
 * Each deprecated attribute that is renamed, with its replacement and
 * whether the deprecated name stays (`backfill`) or goes (`normalize`).
 * Relay treats `transform`, which has no transformations yet, as
 * `normalize`. A `<key>` placeholder stands for one dot-separated segment.
 */
export function attributeRenames(): Record<
  string,
  [replacement: string, status: "backfill" | "normalize"]
> {
  const renames: Record<string, [string, "backfill" | "normalize"]> = {};
  for (const [key, metadata] of Object.entries(ATTRIBUTE_METADATA).sort(
    ([a], [b]) => (a < b ? -1 : 1),
  )) {
    const { replacement, status } = metadata.deprecation ?? {};
    if (!(replacement && status)) {
      continue;
    }
    // Relay rewrites only when both names have a placeholder or neither has.
    if (key.includes("<key>") !== replacement.includes("<key>")) {
      continue;
    }
    renames[key] = [
      replacement,
      status === "backfill" ? "backfill" : "normalize",
    ];
  }
  return renames;
}

/** Write `src/generated/attribute-renames.json`. */
export async function emit(): Promise<void> {
  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, `${JSON.stringify(attributeRenames(), null, 2)}\n`);
}
