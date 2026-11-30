/**
 * sentry sourcemap upload <dir>
 *
 * Upload sourcemaps to Sentry using debug-ID-based matching.
 * Org/project are resolved via the standard cascade (DSN auto-detection,
 * env vars, config defaults) — no slash-separated arg parsing needed.
 */

import { readFile, stat } from "node:fs/promises";
import { relative, resolve } from "node:path";
import {
  dirname as posixDirname,
  relative as posixRelative,
} from "node:path/posix";
import type { SentryContext } from "../../context.js";
import {
  type ArtifactFile,
  DEFAULT_UPLOAD_MAX_WAIT_MS,
  uploadSourcemaps,
} from "../../lib/api/sourcemaps.js";
import { isCi } from "../../lib/ci.js";
import { buildCommand } from "../../lib/command.js";
import {
  choiceListParser,
  parseDirectoryPath,
  parseFilePath,
  parseRelease,
  parseText,
} from "../../lib/completion-target.js";
import { ContextError, ValidationError } from "../../lib/errors.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { resolveOrgAndProject } from "../../lib/resolve-target.js";
import { buildIgnoreMatcher } from "../../lib/scan/index.js";
import {
  assertDirectoryReadable,
  buildEmptyDiscoveryError,
  DEFAULT_EXTENSIONS,
  diagnoseEmptyDiscovery,
  discoverFilePairs,
  injectDirectory,
  type InjectResult,
  readExistingDebugIds,
  resolveUploadTarget,
} from "../../lib/sourcemap/inject.js";
import {
  type SourcesStrip,
  stripSourcemapSources,
} from "../../lib/sourcemap/strip-sources.js";
import {
  addWasmDiscoveryCounts,
  discoverWasmPairs,
  syncWasmPairs,
  type WasmPair,
  type WasmSyncResult,
} from "../../lib/sourcemap/wasm.js";
import { sentry } from "../../lib/app-identity.js";

/** Result type for the upload command. */
type UploadCommandResult = {
  /** Organization slug. Omitted when --allow-empty short-circuits before
   * org/project resolution. */
  org?: string;
  /** Project slug. Omitted in the same short-circuit case. */
  project?: string;
  /** Release version, if provided. */
  release?: string | undefined;
  /** Distribution identifier, if provided. */
  dist?: string | undefined;
  /** Number of file pairs uploaded. */
  filesUploaded: number;
};

/** Format human-readable output for upload results. */
function formatUploadResult(data: UploadCommandResult): string {
  const rows: [string, string][] = [];
  if (data.org) {
    rows.push(["Organization", data.org]);
  }
  if (data.project) {
    rows.push(["Project", data.project]);
  }
  rows.push(["Files uploaded", String(data.filesUploaded)]);
  if (data.release) {
    rows.push(["Release", data.release]);
  }
  if (data.dist) {
    rows.push(["Dist", data.dist]);
  }
  return renderMarkdown(mdKvTable(rows));
}

const usageHint = () => sentry`sourcemap upload <directory>`;

/** Whether `path` does not exist. Other stat failures (e.g. EACCES) are not "missing". */
async function isMissingPath(path: string): Promise<boolean> {
  try {
    await stat(path);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/**
 * Parse `--wait[=seconds]` into a wait limit in seconds.
 *
 * Bare `--wait` parses `""` and keeps the default limit. `0` means no limit.
 */
export function parseWaitSeconds(input: string): number {
  if (input === "") {
    return DEFAULT_UPLOAD_MAX_WAIT_MS / 1000;
  }
  const seconds = Number(input);
  if (!Number.isInteger(seconds) || seconds < 0) {
    throw new ValidationError(
      `--wait takes a whole number of seconds (got "${input}"). Use --wait=0 to wait with no limit.`,
      "wait",
    );
  }
  return seconds;
}

/**
 * Compute the longest common directory prefix across a list of paths.
 *
 * Strips at directory boundaries only — `["a/bc.js", "a/bd.js"]`
 * yields `"a/"` (not `"a/b"`). Returns `""` when no common dir prefix.
 */
function computeCommonPrefix(paths: string[]): string {
  if (paths.length === 0) {
    return "";
  }
  const sorted = [...paths].sort();
  const first = sorted[0];
  const last = sorted.at(-1);
  if (!(first && last)) {
    return "";
  }
  let common = 0;
  for (let i = 0; i < first.length && i < last.length; i += 1) {
    if (first[i] !== last[i]) {
      break;
    }
    if (first[i] === "/") {
      common = i + 1;
    }
  }
  return first.slice(0, common);
}

/** The file-path strips for one upload, each prefix ending in `/`. */
type PathStrip = {
  /** `--strip-prefix` values; the first one a path starts with is removed. */
  prefixes: string[];
  /** Common prefix (`--strip-common-prefix`) removed after them, or `""`. */
  common: string;
};

/**
 * Strip a file path: the first matching explicit prefix, then the common
 * prefix. A prefix the path doesn't start with leaves it unchanged.
 */
function stripPath(path: string, strip: PathStrip): string {
  const prefix = strip.prefixes.find((p) => path.startsWith(p));
  const rest = prefix ? path.slice(prefix.length) : path;
  return strip.common && rest.startsWith(strip.common)
    ? rest.slice(strip.common.length)
    : rest;
}

/** Context shared across artifact-file construction for one upload. */
type ArtifactContext = {
  /** Absolute upload directory (paths are made relative to this). */
  resolvedDir: string;
  /** URL prefix applied to every artifact URL (e.g. `"~/"`). */
  urlPrefix: string;
  /** Directory prefixes to strip from relative paths. */
  pathStrip: PathStrip;
  /** True when `--no-rewrite` is set (upload as-is, keeping existing debug IDs). */
  noRewrite: boolean;
};

/** Compute a file's URL-space relative path (post-strip, forward slashes). */
function urlRelativePath(path: string, ctx: ArtifactContext): string {
  return stripPath(
    relative(ctx.resolvedDir, path).replaceAll("\\", "/"),
    ctx.pathStrip,
  );
}

/**
 * Build the artifact pair for a wasm module and its sourcemap.
 *
 * Structurally the same as the external-map JS case — the module takes the
 * `minified_source` slot — but the debug ID comes off the module's `build_id`
 * rather than from hashing content, and the module is uploaded as the bytes on
 * disk with no injected snippet.
 */
function buildWasmArtifactPair(
  result: WasmSyncResult,
  ctx: ArtifactContext,
): ArtifactFile[] {
  const wasmRelative = urlRelativePath(result.wasmPath, ctx);
  const mapRelative = urlRelativePath(result.mapPath, ctx);
  const debugIdField = result.debugId ? { debugId: result.debugId } : {};
  return [
    {
      path: result.wasmPath,
      ...debugIdField,
      type: "minified_source",
      url: `${ctx.urlPrefix}${wasmRelative}`,
      sourcemapFilename: posixRelative(posixDirname(wasmRelative), mapRelative),
    },
    {
      path: result.mapPath,
      ...debugIdField,
      type: "source_map",
      url: `${ctx.urlPrefix}${mapRelative}`,
    },
  ];
}

/**
 * Build the `minified_source` + `source_map` artifact pair for a discovered
 * file, dispatching on whether the sourcemap is inline or an external file.
 */
function buildArtifactPair(
  result: InjectResult,
  ctx: ArtifactContext,
): ArtifactFile[] {
  const { jsPath, map, debugId } = result;
  const jsRelative = urlRelativePath(jsPath, ctx);
  const debugIdField = debugId ? { debugId } : {};

  if (map.kind === "inline") {
    // Resolve the map bytes to upload:
    // - rewrite path: inject produced the debug-ID-injected map.
    // - --no-rewrite: upload the original inline map decoded at discovery.
    // - rewrite aborted (directive not found): no `injectedMapContent` and not
    //   --no-rewrite → the JS was left unmodified, so upload nothing for it
    //   rather than attaching a debug ID / map the bundle doesn't carry.
    let content = result.injectedMapContent;
    if (!content) {
      if (ctx.noRewrite) {
        content = Buffer.from(map.decoded.json);
      } else {
        return [];
      }
    }
    // Synthetic map URL — the server matches by debug ID, so the filename is
    // cosmetic. Derived from the (post-strip) JS URL.
    const mapRelative = `${jsRelative}.map`;
    return [
      {
        path: jsPath,
        ...debugIdField,
        type: "minified_source",
        url: `${ctx.urlPrefix}${jsRelative}`,
        sourcemapFilename: posixRelative(posixDirname(jsRelative), mapRelative),
      },
      {
        // path is informational for inline maps; content is used instead.
        path: jsPath,
        content,
        ...debugIdField,
        type: "source_map",
        url: `${ctx.urlPrefix}${mapRelative}`,
      },
    ];
  }

  // External map on disk.
  const mapRelative = stripPath(
    relative(ctx.resolvedDir, map.mapPath).replaceAll("\\", "/"),
    ctx.pathStrip,
  );
  return [
    {
      path: jsPath,
      ...debugIdField,
      type: "minified_source",
      url: `${ctx.urlPrefix}${jsRelative}`,
      // Sourcemap header is resolved relative to the JS file's URL. Compute
      // from post-strip URL-space paths so --strip-prefix doesn't break it.
      sourcemapFilename: posixRelative(posixDirname(jsRelative), mapRelative),
    },
    {
      path: map.mapPath,
      ...debugIdField,
      type: "source_map",
      url: `${ctx.urlPrefix}${mapRelative}`,
    },
  ];
}

/**
 * Strip a prefix from the `sources` inside every uploaded sourcemap, in the
 * uploaded copy only (the map on disk is left as it is). Sets `content` on
 * each `source_map` artifact whose sources changed.
 */
async function stripUploadedSources(
  files: ArtifactFile[],
  strip: SourcesStrip,
): Promise<void> {
  for (const file of files) {
    if (file.type !== "source_map") {
      continue;
    }
    const json = file.content
      ? file.content.toString("utf-8")
      : await readFile(file.path, "utf-8");
    const stripped = stripSourcemapSources(json, strip);
    if (stripped !== undefined) {
      file.content = Buffer.from(stripped);
    }
  }
}

export const uploadCommand = buildCommand({
  docs: {
    brief: "Upload sourcemaps to Sentry",
    fullDescription:
      "Upload JavaScript sourcemaps and source files to Sentry using " +
      "debug-ID-based matching.\n\n" +
      "Automatically injects missing debug IDs and runtime registration snippets, preserving existing IDs.\n" +
      "WebAssembly pairs (app.wasm + app.wasm.map) upload alongside, keyed by " +
      "the module's build_id.\n" +
      "Org/project are auto-detected from DSN, env vars, or config defaults.\n\n" +
      "Exits with an error if zero JS + sourcemap pairs are discovered " +
      "(typical cause: bundler not emitting .map files). Pass " +
      "--allow-empty to suppress this check for directories that may " +
      "legitimately be empty or missing.\n\n" +
      "In CI, the command waits up to five minutes for Sentry to finish " +
      "processing the upload and exits with an error if processing fails. " +
      "Elsewhere it exits once Sentry accepts the upload. Pass --wait or " +
      "--no-wait to override, and --wait=<seconds> to change the limit " +
      "(--wait=0 waits with no limit). The value must be attached with =.",
    examples: [
      {
        description: "Upload sourcemaps from dist/",
        run: "sourcemap upload ./dist",
      },
      {
        description: "Upload only the files a glob matches",
        run: "sourcemap upload '.next/static/**'",
      },
      {
        description: "Associate with a release",
        run: "sourcemap upload ./dist --release 1.0.0",
      },
      {
        description: "Set a custom URL prefix",
        run: "sourcemap upload ./dist --url-prefix '~/static/js/'",
      },
      {
        description: "Don't fail when no sourcemaps are found",
        run: "sourcemap upload ./dist --allow-empty",
      },
      {
        description: "Set a release and distribution",
        run: "sourcemap upload ./dist --release 1.0.0 --dist 12345",
      },
      {
        description: "Upload without rewriting sourcemaps",
        run: "sourcemap upload ./dist --no-rewrite",
      },
      {
        description: "Only upload some extensions",
        run: "sourcemap upload ./dist --ext .js,.mjs",
      },
      {
        description: "Wait for Sentry to process the upload outside CI",
        run: "sourcemap upload ./dist --wait",
      },
      {
        description: "Wait up to ten minutes for processing",
        run: "sourcemap upload ./dist --wait=600",
      },
    ],
  },
  output: {
    human: formatUploadResult,
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "Directory containing sourcemaps, or a glob like 'dist/**'",
          parse: parseDirectoryPath,
          placeholder: "directory",
        },
      ],
    },
    flags: {
      release: {
        kind: "parsed",
        parse: parseRelease,
        brief: "Release version to associate with the upload",
        optional: true,
      },
      dist: {
        kind: "parsed",
        parse: parseText,
        brief:
          "Distribution identifier to disambiguate builds within a release",
        optional: true,
      },
      "url-prefix": {
        kind: "parsed",
        parse: parseText,
        brief: "URL prefix for uploaded files",
        optional: true,
        default: "~/",
      },
      ext: {
        kind: "parsed",
        parse: choiceListParser([...DEFAULT_EXTENSIONS]),
        brief:
          "Comma-separated file extensions to process (default: .js,.cjs,.mjs)",
        optional: true,
      },
      ignore: {
        kind: "parsed",
        parse: parseText,
        brief: "Comma-separated glob patterns to exclude (gitignore-style)",
        optional: true,
      },
      "ignore-file": {
        kind: "parsed",
        parse: parseFilePath,
        brief: "Path to a file with gitignore-style patterns to exclude",
        optional: true,
      },
      "strip-prefix": {
        kind: "parsed",
        parse: parseText,
        variadic: true,
        brief:
          "Strip a prefix from uploaded file paths and from the sources " +
          "paths inside sourcemaps (e.g. 'build/'; repeatable, first match wins)",
        optional: true,
      },
      "strip-common-prefix": {
        kind: "boolean",
        brief:
          "Automatically strip the longest common path prefix from all " +
          "files, and each sourcemap's common sources directory",
        optional: true,
        default: false,
      },
      "no-rewrite": {
        kind: "boolean",
        brief: "Upload files as-is without injecting debug IDs",
        optional: true,
        default: false,
      },
      "allow-empty": {
        kind: "boolean",
        brief:
          "Exit successfully when no JS + sourcemap pairs are found or " +
          "the directory does not exist (default: error out to catch " +
          "silent build misconfigurations)",
        optional: true,
        default: false,
      },
      wait: {
        kind: "parsed",
        parse: parseWaitSeconds,
        brief:
          "Wait for the server to fully process the uploaded files, up to " +
          "the given seconds (default: 300, 0 = no limit; on in CI)",
        placeholder: "seconds",
        optional: true,
        inlineOnly: true,
      },
      "no-wait": {
        kind: "boolean",
        brief: "Exit once Sentry accepts the upload, even in CI",
        optional: true,
        default: false,
      },
    },
  },
  async *func(
    this: SentryContext,
    flags: {
      release?: string;
      dist?: string;
      "url-prefix"?: string;
      ext?: string;
      ignore?: string;
      "ignore-file"?: string;
      "strip-prefix"?: string[];
      "strip-common-prefix"?: boolean;
      "no-rewrite"?: boolean;
      "allow-empty"?: boolean;
      wait?: number | string;
      "no-wait"?: boolean;
    },
    dir: string,
  ) {
    if (flags.wait !== undefined && flags["no-wait"]) {
      throw new ValidationError(
        "--wait and --no-wait cannot be used together.",
        "wait",
      );
    }
    // CI must fail when Sentry rejects the bundle, so wait there by default.
    const wait = flags["no-wait"]
      ? false
      : flags.wait !== undefined || isCi(this.env);
    // SDK callers may supply the public string form without Stricli parsing.
    const waitSeconds =
      typeof flags.wait === "string"
        ? parseWaitSeconds(flags.wait)
        : flags.wait;
    let maxWaitMs = DEFAULT_UPLOAD_MAX_WAIT_MS;
    if (waitSeconds !== undefined) {
      maxWaitMs =
        waitSeconds === 0 ? Number.POSITIVE_INFINITY : waitSeconds * 1000;
    }

    // Validate the directory and discover pairs read-only first so we
    // don't write debug IDs when the upload won't proceed (empty dir,
    // typoed path, missing credentials).
    const target = await resolveUploadTarget(dir);
    // --allow-empty treats a missing directory like an empty one, so callers
    // that upload several build outputs one at a time (the bundler plugins)
    // can skip an output this build didn't produce.
    const missing = flags["allow-empty"] && (await isMissingPath(target.dir));
    if (!missing) {
      await assertDirectoryReadable(target.dir);
    }

    const extensions = flags.ext?.split(",").map((e) => e.trim());
    const extSet = extensions
      ? new Set(extensions.map((e) => (e.startsWith(".") ? e : `.${e}`)))
      : undefined;

    const ignorePatterns = flags.ignore
      ? flags.ignore.split(",").map((p) => p.trim())
      : undefined;
    const ignoreMatcher = await buildIgnoreMatcher(
      ignorePatterns,
      flags["ignore-file"],
    );

    const pairs = missing
      ? []
      : await discoverFilePairs(
          target.dir,
          extSet,
          ignoreMatcher,
          target.include,
        );
    const wasmPairs = missing
      ? []
      : await discoverWasmPairs(target.dir, {
          ignoreMatcher,
          include: target.include,
        });

    // Read-only pass, so pairs that can't be used (a `.wasm` that isn't a
    // module, a broken map) count as nothing to upload before any credential
    // check or write. Each skipped pair is warned about here, once.
    const usableWasmPairs: WasmPair[] = (
      await syncWasmPairs(wasmPairs, { dryRun: true })
    )
      .filter((result) => !result.skipped)
      .map(({ wasmPath, mapPath }) => ({ wasmPath, mapPath }));

    if (pairs.length === 0 && usableWasmPairs.length === 0) {
      if (!flags["allow-empty"]) {
        if (wasmPairs.length > 0) {
          throw new ValidationError(
            `Found ${wasmPairs.length} wasm sourcemap pair(s) in '${dir}' ` +
              "but none can be uploaded; see the warnings above. Pass " +
              "--allow-empty to suppress.",
            "directory",
          );
        }
        const diag = await addWasmDiscoveryCounts(
          target.dir,
          await diagnoseEmptyDiscovery(target.dir, {
            extensions,
            ignoreMatcher,
            include: target.include,
          }),
          { ignoreMatcher, include: target.include },
        );
        throw buildEmptyDiscoveryError(dir, diag);
      }
      // --allow-empty: nothing to upload, so don't require Sentry
      // credentials. This makes the flag actually usable in the
      // library-only / conditional-release-skip cases the docs name.
      yield new CommandOutput({
        release: flags.release,
        dist: flags.dist,
        filesUploaded: 0,
      });
      return {
        hint: missing
          ? `Directory '${target.dir}' does not exist, so nothing was uploaded from it.`
          : "No JS + sourcemap pairs found in the target directory. " +
            "If this is unexpected, check your bundler emits .map files.",
      };
    }

    const resolved = await resolveOrgAndProject({
      cwd: this.cwd,
      usageHint: usageHint(),
    });
    if (!resolved) {
      throw new ContextError("Organization and project", usageHint());
    }
    const { org, project } = resolved;

    const results: InjectResult[] = flags["no-rewrite"]
      ? await readExistingDebugIds(pairs)
      : await injectDirectory(target.dir, {
          extensions,
          ignoreMatcher,
          include: target.include,
        });

    // `--no-rewrite` runs the wasm sync read-only: nothing is stamped and no
    // map is rewritten, but a `build_id` already on disk still identifies the
    // pair, so it rides along on the manifest entries.
    // Skipped pairs were already warned about and are left out of the upload.
    const wasmResults = (
      await syncWasmPairs(usableWasmPairs, { dryRun: flags["no-rewrite"] })
    ).filter((result) => !result.skipped);

    const urlPrefix = flags["url-prefix"] ?? "~/";

    // Build artifact file list with paths relative to the upload directory
    const resolvedDir = resolve(target.dir);
    // Normalize each --strip-prefix to end with "/" so it strips at
    // directory boundaries. Without this, "build" would strip from
    // "build/app.js" leaving "/app.js" instead of "app.js".
    const prefixes = (flags["strip-prefix"] ?? [])
      .filter(Boolean)
      .map((p) => (p.endsWith("/") ? p : `${p}/`));
    const pathStrip: PathStrip = { prefixes, common: "" };
    if (flags["strip-common-prefix"]) {
      // The common prefix of the paths left after the explicit prefixes.
      // Only the JS path participates for inline maps (no standalone .map
      // file). Wasm pairs contribute both paths, so a wasm-only upload strips
      // its own common directory just as a JS one does.
      const allPaths = [
        ...results.flatMap((r) =>
          [r.jsPath, r.mapPath].filter(
            (path): path is string => path !== undefined,
          ),
        ),
        ...wasmResults.flatMap((w) => [w.wasmPath, w.mapPath]),
      ];
      const allRelative = allPaths.map((path) =>
        stripPath(relative(resolvedDir, path).replaceAll("\\", "/"), pathStrip),
      );
      pathStrip.common = computeCommonPrefix(allRelative);
    }

    const artifactCtx: ArtifactContext = {
      resolvedDir,
      urlPrefix,
      pathStrip,
      noRewrite: flags["no-rewrite"] ?? false,
    };
    const artifactFiles: ArtifactFile[] = [
      ...results.flatMap((result) => buildArtifactPair(result, artifactCtx)),
      ...wasmResults.flatMap((result) =>
        buildWasmArtifactPair(result, artifactCtx),
      ),
    ];

    // As in sentry-cli, the strip flags also rewrite each map's `sources`.
    // Only the uploaded copy changes, so this applies with --no-rewrite too.
    if (prefixes.length > 0 || flags["strip-common-prefix"]) {
      await stripUploadedSources(artifactFiles, {
        prefixes,
        common: flags["strip-common-prefix"] ?? false,
      });
    }

    await uploadSourcemaps({
      org,
      project,
      release: flags.release,
      dist: flags.dist,
      files: artifactFiles,
      wait,
      maxWaitMs,
    });

    // Count actually-uploaded pairs (one minified_source entry per pair).
    // buildArtifactPair returns no entries for inline pairs whose rewrite was
    // aborted, so this excludes skipped pairs that results.length would count.
    const filesUploaded = artifactFiles.filter(
      (f) => f.type === "minified_source",
    ).length;

    yield new CommandOutput({
      org,
      project,
      release: flags.release,
      dist: flags.dist,
      filesUploaded,
    });
    return;
  },
});
