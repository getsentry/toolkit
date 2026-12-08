/**
 * Strip path prefixes from the `sources` of a sourcemap, the way sentry-cli's
 * `sourcemaps upload --strip-prefix` / `--strip-common-prefix` did
 * (rust-sourcemap's `RewriteOptions::strip_prefixes`), with three
 * departures: backslashes in `sources` become `/` first, `sourceRoot` is not
 * prepended to Windows drive paths, and the common prefix stops at each
 * source's directory.
 */

import { readFile } from "node:fs/promises";
import type { ArtifactFile } from "../api/sourcemaps.js";
import { mapBounded } from "../fan-out.js";
import { logger } from "../logger.js";
import { CONCURRENCY_LIMIT } from "../scan/constants.js";

const log = logger.withTag("sourcemap.strip-sources");

/**
 * What to strip: explicit prefixes, and with `common`, each map's common
 * prefix after them. Each source loses the first one it starts with.
 */
export type SourcesStrip = {
  prefixes?: readonly string[];
  common?: boolean;
};

/** The parts of a regular or index sourcemap that this module reads. */
type SourcemapJson = {
  sources?: unknown;
  sourceRoot?: unknown;
  sections?: unknown;
};

/** Whether `path` is a POSIX or Windows drive absolute path. */
function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[a-zA-Z]:\/./.test(path);
}

/**
 * The longest common directory of the absolute paths in `sources`, compared
 * by path component. Returns `undefined` when there is none (or it is only
 * `/`). Relative sources do not take part.
 *
 * Unlike rust-sourcemap's `find_common_prefix`, which sentry-cli used, each
 * path's file name is dropped first, so a map with one absolute source has
 * its directory stripped instead of being left alone.
 */
function findCommonSourcesPrefix(sources: string[]): string | undefined {
  const split = sources
    .filter(isAbsolutePath)
    .map((source) => source.split("/").slice(0, -1));
  if (split.length === 0) {
    return;
  }
  split.sort((a, b) => a.length - b.length);
  const shortest = split[0] ?? [];
  let matched = shortest.length;
  for (const parts of split) {
    let n = 0;
    while (n < matched && parts[n] === shortest[n]) {
      n += 1;
    }
    matched = n;
  }
  const prefix = shortest.slice(0, matched).join("/");
  return prefix && prefix !== "/" ? prefix : undefined;
}

/**
 * Remove the first of `prefixes` (each with a trailing `/` added if missing)
 * that `source` starts with.
 */
function stripFirstPrefix(source: string, prefixes: readonly string[]): string {
  for (const prefix of prefixes) {
    const withSlash = prefix.endsWith("/") ? prefix : `${prefix}/`;
    if (source.startsWith(withSlash)) {
      return source.slice(withSlash.length);
    }
  }
  return source;
}

/**
 * Prepend a `sourceRoot` to a source, unless the source is already absolute
 * or a URL, as sentry-cli did before stripping. Unlike sentry-cli, Windows
 * drive paths (`C:/…`) count as absolute too.
 */
function applySourceRoot(root: string, source: string): string {
  if (
    isAbsolutePath(source) ||
    source.startsWith("http:") ||
    source.startsWith("https:")
  ) {
    return source;
  }
  return `${root.endsWith("/") ? root.slice(0, -1) : root}/${source}`;
}

/** String entries of a map's `sources` array. */
function stringSources(map: SourcemapJson): string[] {
  return Array.isArray(map.sources)
    ? map.sources.filter((s): s is string => typeof s === "string")
    : [];
}

/** The regular maps inside an index map's `sections`, or the map itself. */
function regularMaps(map: SourcemapJson): SourcemapJson[] {
  if (!Array.isArray(map.sections)) {
    return [map];
  }
  return map.sections.flatMap((section: unknown) => {
    const inner = (section as { map?: unknown } | null)?.map;
    return inner && typeof inner === "object" ? regularMaps(inner) : [];
  });
}

/**
 * Turn backslashes in a map's `sources` into `/`, as inject does when it
 * rewrites a map. Returns true when the map changed.
 */
function normalizeSeparators(map: SourcemapJson): boolean {
  const sources = map.sources;
  if (!Array.isArray(sources)) {
    return false;
  }
  map.sources = sources.map((s: unknown) =>
    typeof s === "string" ? s.replaceAll("\\", "/") : s,
  );
  return (map.sources as unknown[]).some((s, i) => s !== sources[i]);
}

/**
 * Fold a map's `sourceRoot` into its `sources` and drop `sourceRoot`, so the
 * strip applies to the full source paths. Returns true when the map changed.
 */
function foldSourceRoot(map: SourcemapJson): boolean {
  const root = map.sourceRoot;
  if (typeof root !== "string" || root === "" || !Array.isArray(map.sources)) {
    return false;
  }
  map.sources = map.sources.map((s: unknown) =>
    typeof s === "string" ? applySourceRoot(root, s) : s,
  );
  delete map.sourceRoot;
  return true;
}

/**
 * Strip prefixes from the `sources` paths inside a sourcemap.
 *
 * As in sentry-cli, each source loses the first prefix (plus `/`) it starts
 * with, others stay as they are, and a non-empty `sourceRoot` is folded into
 * `sources` first. Backslashes in `sources` become `/` before that. With
 * `common`, the common directory of the map's absolute sources (see
 * {@link findCommonSourcesPrefix}; for an index map, of all its sections'
 * sources) is tried after the explicit prefixes.
 *
 * @param json - Sourcemap JSON text
 * @param strip - The prefixes to strip, and whether to strip the common one
 * @returns The rewritten JSON, or `undefined` when nothing changed or the
 *   text is not a JSON object
 */
export function stripSourcemapSources(
  json: string,
  strip: SourcesStrip,
): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    log.debug("Not stripping sources of a sourcemap that is not JSON", error);
    return;
  }
  if (!parsed || typeof parsed !== "object") {
    return;
  }
  const map = parsed as SourcemapJson;
  const maps = regularMaps(map);
  let common: string | undefined;
  let changed = maps.map(normalizeSeparators).some(Boolean);
  if (strip.common && Array.isArray(map.sections)) {
    // v2 flattened index maps first, so the common prefix spans every
    // section and is computed after each section's sourceRoot is applied.
    changed = maps.map(foldSourceRoot).some(Boolean) || changed;
    common = findCommonSourcesPrefix(maps.flatMap(stringSources));
  } else if (strip.common) {
    // For a regular map, v2 computed the common prefix before applying
    // sourceRoot.
    common = findCommonSourcesPrefix(stringSources(map));
  }
  const prefixes = [...(strip.prefixes ?? []), ...(common ? [common] : [])];
  for (const m of maps) {
    changed = foldSourceRoot(m) || changed;
    const sources = m.sources;
    if (prefixes.length > 0 && Array.isArray(sources)) {
      m.sources = sources.map((s: unknown) =>
        typeof s === "string" ? stripFirstPrefix(s, prefixes) : s,
      );
      changed ||= (m.sources as unknown[]).some((s, i) => s !== sources[i]);
    }
  }
  return changed ? JSON.stringify(map) : undefined;
}

/**
 * Strip prefixes from the `sources` inside every sourcemap to upload, in the
 * uploaded copy only (the map on disk is left as it is). Sets `content` on
 * each `source_map` artifact whose sources changed.
 */
export async function stripArtifactSources(
  files: ArtifactFile[],
  strip: SourcesStrip,
): Promise<void> {
  await mapBounded(
    files.filter((file) => file.type === "source_map"),
    async (file) => {
      const json = file.content
        ? file.content.toString("utf-8")
        : await readFile(file.path, "utf-8");
      const stripped = stripSourcemapSources(json, strip);
      if (stripped !== undefined) {
        file.content = Buffer.from(stripped);
      }
    },
    CONCURRENCY_LIMIT,
  );
}

/**
 * Strip a project root from the `sources` of the sourcemaps to upload, so
 * frames carry `App.tsx` and not the build machine's path. Metro writes
 * absolute source paths; sentry-cli's `react-native` commands stripped the
 * project root the same way.
 */
export async function stripProjectRoot(
  files: ArtifactFile[],
  projectRoot: string,
): Promise<void> {
  // `sources` are compared with `/` separators, also on Windows.
  await stripArtifactSources(files, {
    prefixes: [projectRoot.replaceAll("\\", "/")],
  });
}
