/**
 * Sentry platform identifiers: the snapshot of the release registry's list
 * that this CLI was built with, the platforms each wizard sets up, and
 * suggestions for a mistyped identifier.
 *
 * The live list comes from the registry through `getPlatforms()` in
 * `release-registry.ts`. This module stays free of network code because
 * shell completion imports it.
 */

import { levenshtein } from "./fuzzy.js";
import snapshot from "./platform-snapshot.json" with { type: "json" };
import type { WizardIntegration } from "./wizard/run.js";

/** A Sentry platform and the SDK that sets it up, as the release registry lists it. */
export type RegistryPlatform = {
  /** Platform identifier, such as `python-django` */
  readonly platform: string;
  /** Registry ID of the SDK that sets it up, such as `sentry.python` */
  readonly sdk: string | null;
  /** That SDK's package, such as `pypi:sentry-sdk` */
  readonly package: string | null;
  /** Latest version of the package */
  readonly version: string | null;
  readonly repoUrl: string | null;
  readonly docsUrl: string | null;
};

/** A {@link RegistryPlatform} and the `sentry wizard` integration that sets it up. */
export type PlatformInfo = RegistryPlatform & {
  readonly wizard: WizardIntegration | null;
};

/**
 * The registry's platforms when this CLI was built: the fallback when the
 * registry can't be reached, and the list shell completion offers.
 * `pnpm run update:platform-snapshot` refreshes it.
 */
export const PLATFORM_SNAPSHOT: readonly RegistryPlatform[] = snapshot;

/** `other`, which Sentry accepts for a project on no listed platform. */
export const OTHER_PLATFORM: RegistryPlatform = {
  platform: "other",
  sdk: null,
  package: null,
  version: null,
  repoUrl: null,
  docsUrl: null,
};

/** The `sentry wizard` integration that sets up each platform it covers. */
export const WIZARD_PLATFORMS: Readonly<
  Partial<Record<string, WizardIntegration>>
> = {
  android: "android",
  "apple-ios": "ios",
  expo: "react-native",
  flutter: "flutter",
  "javascript-angular": "angular",
  "javascript-nextjs": "nextjs",
  "javascript-nuxt": "nuxt",
  "javascript-react-router": "react-router",
  "javascript-remix": "remix",
  "javascript-sveltekit": "sveltekit",
  "node-cloudflare-pages": "cloudflare",
  "node-cloudflare-workers": "cloudflare",
  "react-native": "react-native",
};

/** Platform identifiers of {@link PLATFORM_SNAPSHOT}, with `other`. */
export const SNAPSHOT_PLATFORM_IDS: readonly string[] = [
  ...PLATFORM_SNAPSHOT,
  OTHER_PLATFORM,
]
  .map((info) => info.platform)
  .sort();

/** Curated subset shown in help text when platform is missing or invalid. */
export const COMMON_PLATFORMS = [
  "javascript",
  "javascript-react",
  "javascript-nextjs",
  "javascript-vue",
  "javascript-angular",
  "javascript-svelte",
  "javascript-remix",
  "javascript-astro",
  "node",
  "node-express",
  "python",
  "python-django",
  "python-flask",
  "python-fastapi",
  "go",
  "ruby",
  "ruby-rails",
  "php",
  "php-laravel",
  "java",
  "android",
  "dotnet",
  "react-native",
  "apple-ios",
  "rust",
  "elixir",
  "flutter",
] as const;

function addUnique(arr: string[], value: string): void {
  if (!arr.includes(value)) {
    arr.push(value);
  }
}

function findSuffixMatches(
  invalid: string,
  platforms: readonly string[],
): string[] {
  const results: string[] = [];
  const suffix = `-${invalid}`;
  for (const p of platforms) {
    if (p.endsWith(suffix)) {
      results.push(p);
    }
  }
  return results;
}

function findPrefixMatches(
  invalid: string,
  platforms: readonly string[],
): string[] {
  const results: string[] = [];
  const prefix = `${invalid}-`;
  for (const p of platforms) {
    if (p.startsWith(prefix)) {
      results.push(p);
    }
  }
  return results;
}

function findSwapMatches(
  invalid: string,
  platforms: readonly string[],
): string[] {
  const dashIdx = invalid.indexOf("-");
  if (dashIdx <= 0) {
    return [];
  }

  const results: string[] = [];
  const suffix = invalid.slice(dashIdx + 1);

  if (platforms.includes(suffix)) {
    results.push(suffix);
  }

  const swapped = `${suffix}-${invalid.slice(0, dashIdx)}`;
  if (platforms.includes(swapped)) {
    results.push(swapped);
  }

  // Try suffix as a family prefix (e.g. "node-*" for suffix "node")
  const suffixPrefix = `${suffix}-`;
  // Try suffix as a component in other platforms (e.g. "*-hono" for suffix "hono")
  const suffixSuffix = `-${suffix}`;
  // Also match suffix as a middle component (e.g. "cloudflare" in "node-cloudflare-workers")
  const suffixMiddle = `-${suffix}-`;
  for (const p of platforms) {
    if (p.startsWith(suffixPrefix) && p !== swapped) {
      results.push(p);
    } else if (p.endsWith(suffixSuffix) && p !== invalid) {
      results.push(p);
    } else if (p.includes(suffixMiddle)) {
      results.push(p);
    }
  }

  return results;
}

function findFuzzyMatches(
  invalid: string,
  platforms: readonly string[],
): string[] {
  const threshold = Math.max(2, Math.floor(invalid.length / 3));
  const scored: { platform: string; dist: number }[] = [];
  for (const p of platforms) {
    const dist = levenshtein(invalid, p);
    if (dist <= threshold) {
      scored.push({ platform: p, dist });
    }
  }
  scored.sort((a, b) => a.dist - b.dist);
  return scored.map((s) => s.platform);
}

/**
 * Suggest close matches among `platforms` for an invalid platform string.
 * Returns up to 15 suggestions sorted by relevance.
 */
export function suggestPlatform(
  invalid: string,
  platforms: readonly string[],
): string[] {
  const suggestions: string[] = [];

  for (const m of findSuffixMatches(invalid, platforms)) {
    addUnique(suggestions, m);
  }
  for (const m of findPrefixMatches(invalid, platforms)) {
    addUnique(suggestions, m);
  }
  for (const m of findSwapMatches(invalid, platforms)) {
    addUnique(suggestions, m);
  }

  if (suggestions.length === 0) {
    for (const m of findFuzzyMatches(invalid, platforms)) {
      addUnique(suggestions, m);
      // Also include family members (e.g. "node" → "node-express", "node-hono")
      for (const child of findPrefixMatches(m, platforms)) {
        addUnique(suggestions, child);
      }
    }
  }

  return suggestions.slice(0, 15);
}
