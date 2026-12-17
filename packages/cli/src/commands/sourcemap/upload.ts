/**
 * sentry sourcemap upload [<org>/<project>] <dir>
 *
 * Upload sourcemaps to Sentry using debug-ID-based matching.
 * The target is an optional first argument (`upload-target.ts`); without it,
 * org/project are resolved via the standard cascade (env vars, config
 * defaults, DSN auto-detection).
 */

import { stat } from "node:fs/promises";
import { relative, resolve } from "node:path";
import {
  dirname as posixDirname,
  relative as posixRelative,
} from "node:path/posix";
import type { SentryContext } from "../../context.js";
import {
  type ArtifactFile,
  uploadSourcemaps,
} from "../../lib/api/sourcemaps.js";
import { buildCommand } from "../../lib/command.js";
import { parseRelease, parseText } from "../../lib/completion-target.js";
import { mdKvTable, renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import { releaseForDist } from "../../lib/release-version.js";
import { missingDebugIdWarning } from "../../lib/sourcemap/hermes.js";
import {
  assertDirectoryReadable,
  buildEmptyDiscoveryError,
  buildIgnoreMatcher,
  diagnoseEmptyDiscovery,
  discoverFilePairs,
  injectDirectory,
  type InjectResult,
  readExistingDebugIds,
  resolveUploadTarget,
} from "../../lib/sourcemap/inject.js";
import { stripArtifactSources } from "../../lib/sourcemap/strip-sources.js";
import {
  discoverWasmModules,
  uploadWasmModules,
} from "../../lib/sourcemap/wasm.js";
import {
  EXT_FLAG,
  IGNORE_FILE_FLAG,
  IGNORE_FLAG,
  NO_WAIT_FLAG,
  resolveUploadWait,
  WAIT_FLAG,
  splitListFlag,
} from "../../lib/upload-flags.js";
import {
  requireOnePath,
  type UploadArguments,
  uploadArguments,
  uploadTargetDescription,
} from "../../lib/upload-target.js";
import { sentry } from "../../lib/app-identity.js";

const log = logger.withTag("sourcemap.upload");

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
  /** Number of JavaScript file pairs uploaded. */
  filesUploaded: number;
  /** Number of WebAssembly modules uploaded with their source map. */
  wasmModulesUploaded: number;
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
  if (data.wasmModulesUploaded > 0) {
    rows.push(["WebAssembly modules", String(data.wasmModulesUploaded)]);
  }
  if (data.release) {
    rows.push(["Release", data.release]);
  }
  if (data.dist) {
    rows.push(["Dist", data.dist]);
  }
  return renderMarkdown(mdKvTable(rows));
}

const usageHint = () => sentry`sourcemap upload [<org>/<project>] <directory>`;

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

/** Compute a JS file's URL-space relative path (post-strip, forward slashes). */
function jsRelativePath(jsPath: string, ctx: ArtifactContext): string {
  return stripPath(
    relative(ctx.resolvedDir, jsPath).replaceAll("\\", "/"),
    ctx.pathStrip,
  );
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
  const jsRelative = jsRelativePath(jsPath, ctx);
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

export const uploadCommand = buildCommand({
  docs: {
    brief: "Upload sourcemaps to Sentry",
    fullDescription:
      "Upload JavaScript sourcemaps and source files to Sentry using " +
      "debug-ID-based matching.\n\n" +
      "Automatically injects missing debug IDs and runtime registration snippets, preserving existing IDs.\n" +
      "Hermes bytecode bundles are never modified; one without a debug ID is " +
      "uploaded without one, so events match it by release and dist (and " +
      "nothing matches it without --release).\n" +
      `${uploadTargetDescription(true)}\n\n` +
      "WebAssembly modules with a source map next to them (app.wasm + " +
      "app.wasm.map) are uploaded too, as debug files, so Sentry can " +
      "symbolicate their frames. A module without a build id gets one, " +
      "unless --no-rewrite is set.\n\n" +
      "Exits with an error if zero JS + sourcemap pairs and no WebAssembly " +
      "module with a source map are discovered " +
      "(typical cause: bundler not emitting .map files). Pass " +
      "--allow-empty to suppress this check for directories that may " +
      "legitimately be empty or missing.\n\n" +
      "Sentry keeps a distribution only under a release, so --dist without " +
      "--release uses the release `sentry release propose-version` " +
      "detects.\n\n" +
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
        description: "Upload to a given org and project",
        run: "sourcemap upload my-org/my-project ./dist",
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
    positional: uploadArguments({
      brief:
        "[<org>/<project>] <directory containing sourcemaps, or a glob like 'dist/**'>",
      usageHint,
      single: {
        name: "directory",
        brief: "Directory containing sourcemaps, or a glob like 'dist/**'",
      },
      directory: true,
    }),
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
      ext: EXT_FLAG,
      ignore: IGNORE_FLAG,
      "ignore-file": IGNORE_FILE_FLAG,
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
      wait: WAIT_FLAG,
      "no-wait": NO_WAIT_FLAG,
    },
  },
  async *func(
    this: SentryContext,
    flags: {
      release?: string;
      dist?: string;
      "url-prefix"?: string;
      ext?: readonly string[];
      ignore?: readonly string[];
      "ignore-file"?: string[];
      "strip-prefix"?: string[];
      "strip-common-prefix"?: boolean;
      "no-rewrite"?: boolean;
      "allow-empty"?: boolean;
      wait?: number | string;
      "no-wait"?: boolean;
    },
    args: UploadArguments,
  ) {
    const dir = requireOnePath(args.parsed, "Sourcemap directory", usageHint());
    const { wait, maxWaitMs } = resolveUploadWait(flags, this.env);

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

    const extensions = splitListFlag(flags.ext);
    const extSet = extensions
      ? new Set(extensions.map((e) => (e.startsWith(".") ? e : `.${e}`)))
      : undefined;

    const ignorePatterns = splitListFlag(flags.ignore);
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

    const wasmModules = missing
      ? []
      : await discoverWasmModules(target.dir, {
          ignoreMatcher,
          include: target.include,
        });

    if (pairs.length === 0 && wasmModules.length === 0) {
      if (!flags["allow-empty"]) {
        const diag = await diagnoseEmptyDiscovery(target.dir, {
          extensions,
          include: target.include,
        });
        throw buildEmptyDiscoveryError(dir, diag);
      }
      // --allow-empty: nothing to upload, so don't require Sentry
      // credentials. This makes the flag actually usable in the
      // library-only / conditional-release-skip cases the docs name.
      yield new CommandOutput({
        release: flags.release,
        dist: flags.dist,
        filesUploaded: 0,
        wasmModulesUploaded: 0,
      });
      return {
        hint: missing
          ? `Directory '${target.dir}' does not exist, so nothing was uploaded from it.`
          : "No JS + sourcemap pairs found in the target directory. " +
            "If this is unexpected, check your bundler emits .map files.",
      };
    }

    const { org, project } = await args.resolved;
    const release = releaseForDist(
      flags.release,
      Boolean(flags.dist),
      this.env,
      this.cwd,
    );

    const results: InjectResult[] = flags["no-rewrite"]
      ? await readExistingDebugIds(pairs)
      : await injectDirectory(target.dir, {
          extensions,
          ignoreMatcher,
          include: target.include,
        });

    for (const r of results) {
      if (r.skipReason === "hermes_bytecode") {
        log.warn(missingDebugIdWarning({ bundle: r.jsPath, release }));
      }
    }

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
      // Only the JS path participates for inline maps (no standalone .map file).
      const allRelative = results.flatMap((r) =>
        [r.jsPath, r.mapPath]
          .filter((path): path is string => path !== undefined)
          .map((path) =>
            stripPath(
              relative(resolvedDir, path).replaceAll("\\", "/"),
              pathStrip,
            ),
          ),
      );
      pathStrip.common = computeCommonPrefix(allRelative);
    }

    const artifactFiles: ArtifactFile[] = results.flatMap((result) =>
      buildArtifactPair(result, {
        resolvedDir,
        urlPrefix,
        pathStrip,
        noRewrite: flags["no-rewrite"] ?? false,
      }),
    );

    // As in sentry-cli, the strip flags also rewrite each map's `sources`.
    // Only the uploaded copy changes, so this applies with --no-rewrite too.
    if (prefixes.length > 0 || flags["strip-common-prefix"]) {
      await stripArtifactSources(artifactFiles, {
        prefixes,
        common: flags["strip-common-prefix"] ?? false,
      });
    }

    // A build output with only wasm modules has no artifact bundle to send.
    if (artifactFiles.length > 0) {
      await uploadSourcemaps({
        org,
        project,
        release,
        dist: flags.dist,
        files: artifactFiles,
        wait,
        maxWaitMs,
      });
    }

    const wasm = await uploadWasmModules({
      modules: wasmModules,
      org,
      project,
      rewrite: !flags["no-rewrite"],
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
      release,
      dist: flags.dist,
      filesUploaded,
      wasmModulesUploaded: wasm.modulesUploaded,
    });

    const problems = [
      ...wasm.skipped.map((m) => `${m.path} was not uploaded: ${m.reason}`),
      ...wasm.failures.map(
        (r) => `${r.name}: ${r.state}${r.detail ? ` (${r.detail})` : ""}`,
      ),
    ];
    if (problems.length > 0) {
      // A module that isn't uploaded can't be symbolicated, so CI must notice.
      this.process.exitCode = 1;
      return {
        hint: `WebAssembly upload incomplete: ${problems.join("; ")}`,
      };
    }
    return;
  },
});
