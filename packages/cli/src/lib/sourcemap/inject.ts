/**
 * Directory-level debug ID injection.
 *
 * Scans a directory for JavaScript files and their companion sourcemaps,
 * then injects Sentry debug IDs into each pair.
 */

import { open, readFile, stat } from "node:fs/promises";
import { dirname, relative, resolve as resolvePath } from "node:path";
import ignore from "ignore";
import picomatch from "picomatch";
import { NODE_MODULES_DIRNAME } from "../constants.js";
import { ValidationError } from "../errors.js";
import { mapBounded } from "../fan-out.js";
import { logger } from "../logger.js";
import { isPathInside, isRemoteUrl } from "../path-utils.js";
import { isLikelyBinary } from "../scan/binary.js";
import { CONCURRENCY_LIMIT } from "../scan/constants.js";
import { walkFiles } from "../scan/index.js";
import {
  hasDebugIdRegistration,
  injectDebugId,
  injectInlineDebugId,
  readJsDebugId,
  readRegisteredDebugId,
  readSourcemapDebugId,
} from "./debug-id.js";
import {
  type DecodedInlineMap,
  isInlineSourcemapUrl,
  tryDecodeInlineSourcemap,
} from "./inline-sourcemap.js";

const log = logger.withTag("sourcemap.inject");

/** Default JavaScript file extensions to scan. */
export const DEFAULT_EXTENSIONS = new Set([".js", ".cjs", ".mjs"]);

/**
 * The location of a JavaScript file's sourcemap.
 *
 * - `external`: a companion `.map` file on disk (convention `<name>.map` or a
 *   relative `sourceMappingURL` directive).
 * - `inline`: a base64 data URL embedded in the JS file itself (no `.map` file).
 */
export type MapSource =
  | { kind: "external"; mapPath: string }
  | { kind: "inline"; jsPath: string; decoded: DecodedInlineMap };

/** Result of injecting a single file pair. */
export type InjectResult = {
  /** Path to the JavaScript file. */
  jsPath: string;
  /** Discriminated location of the sourcemap (external file vs inline data URL). */
  map: MapSource;
  /**
   * Path to the companion sourcemap on disk. Set only for external maps;
   * `undefined` for inline maps (which have no standalone file).
   */
  mapPath?: string | undefined;
  /** Whether injection changed the files (or would change them in dry-run mode). */
  injected: boolean;
  /** The debug ID (injected or pre-existing). */
  debugId: string;
  /**
   * The debug-ID-injected sourcemap content, as a Buffer. Populated only for
   * inline maps (which have no `.map` file on disk) so the upload path can
   * ship it as a standalone artifact. `undefined` for external maps — read
   * those from `mapPath` instead.
   */
  injectedMapContent?: Buffer | undefined;
};

/** Options for directory-level injection. */
export type InjectDirectoryOptions = {
  /** File extensions to process (default: .js, .cjs, .mjs). */
  extensions?: string[] | undefined;
  /** If true, report what would be modified without writing. */
  dryRun?: boolean | undefined;
  /** Glob patterns (gitignore-style) to exclude from processing. */
  ignorePatterns?: string[];
  /** Pre-built ignore matcher (takes precedence over ignorePatterns). */
  ignoreMatcher?: ReturnType<typeof ignore> | undefined;
  /** Keep only pairs this filter accepts. See {@link UploadTarget.include}. */
  include?: PathFilter | undefined;
};

/**
 * Predicate over a POSIX path relative to the scanned directory.
 * Returns `true` to keep the file.
 */
export type PathFilter = (relativePath: string) => boolean;

/**
 * A directory to scan, resolved from a `sourcemap upload` target.
 */
export type UploadTarget = {
  /** Directory to walk. */
  dir: string;
  /**
   * Set only when the target was a glob such as `.next/static/**`. A pair is
   * kept when the glob matches its JS file or its external `.map` file, so
   * both `dist/*.js` and `dist/*.map` select the same pairs.
   *
   * Hidden directories are walked and left to the glob, which matches a dot
   * segment only when the pattern names it, like the `glob` package the
   * bundler plugins expand `sourcemaps.assets` with.
   */
  include?: PathFilter;
};

/**
 * Resolve a `sourcemap upload` target into a directory plus an optional
 * glob filter.
 *
 * Bundler plugins pass their `sourcemaps.assets` option straight through,
 * and that option is documented as a glob (`.next/static/**`). The walk
 * starts at the glob's static base (`.next/static`) and the rest of the
 * pattern filters the pairs.
 *
 * A path that exists as a directory always wins, so a literal directory
 * with glob characters in its name (Next.js `app/[locale]`) still works.
 *
 * @param target - Directory path or glob pattern from the command line
 * @returns The directory to scan and, for globs, the filter to apply
 */
export async function resolveUploadTarget(
  target: string,
): Promise<UploadTarget> {
  const scan = picomatch.scan(target);
  if (!scan.isGlob || (await isDirectory(target))) {
    return { dir: target };
  }
  return { dir: scan.base || ".", include: picomatch(scan.glob) };
}

/** Whether `path` exists and is a directory. */
async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (err) {
    log.debug(`could not stat upload target ${path}`, err);
    return false;
  }
}

/** POSIX path of `path` relative to `absDir`, for glob and ignore matching. */
export function relativePosix(absDir: string, path: string): string {
  return relative(absDir, path).replaceAll("\\", "/");
}

/**
 * Scan a directory for JS + sourcemap pairs and inject debug IDs.
 *
 * Recursively discovers `.js`/`.mjs`/`.cjs` files, checks for a
 * companion `.map` file, and injects debug IDs into each pair.
 *
 * @param dir - Directory to scan
 * @param options - Scanning options
 * @returns Array of results (one per file pair found)
 */
export async function injectDirectory(
  dir: string,
  options: InjectDirectoryOptions = {},
): Promise<InjectResult[]> {
  const extensions = options.extensions
    ? new Set(options.extensions.map((e) => (e.startsWith(".") ? e : `.${e}`)))
    : DEFAULT_EXTENSIONS;

  const ig =
    options.ignoreMatcher ?? (await buildIgnoreMatcher(options.ignorePatterns));
  const filePairs = await discoverFilePairs(
    dir,
    extensions,
    ig,
    options.include,
  );

  if (options.dryRun) {
    return await mapBounded(
      filePairs,
      async ({ jsPath, map }): Promise<InjectResult> => {
        // Match the real run's ID precedence and runtime registration check.
        const jsBytes = await readFile(jsPath);
        const js = jsBytes.toString("utf-8");
        const binary = isLikelyBinary(jsBytes);
        const existing = await readPairDebugId(js, map);
        // An ID the bundle only registers at runtime is reused; the file still
        // changes, since the comment and the map ID are written.
        const registered =
          existing || binary ? undefined : readRegisteredDebugId(js);
        return {
          jsPath,
          map,
          mapPath: map.kind === "external" ? map.mapPath : undefined,
          injected: !(
            existing &&
            (binary || hasDebugIdRegistration(js, existing))
          ),
          debugId: existing ?? registered ?? "(pending)",
        };
      },
      CONCURRENCY_LIMIT,
    );
  }

  const results: InjectResult[] = [];
  for (const { jsPath, map } of filePairs) {
    const mapPath = map.kind === "external" ? map.mapPath : undefined;
    if (map.kind === "external") {
      // oxlint-disable-next-line no-await-in-loop -- two bundles can reference one map file, so writes run one pair at a time
      const r = await injectDebugId(jsPath, map.mapPath);
      results.push({
        jsPath,
        map,
        mapPath,
        injected: r.wasInjected,
        debugId: r.debugId,
      });
    } else {
      // oxlint-disable-next-line no-await-in-loop -- two bundles can reference one map file, so writes run one pair at a time
      const r = await injectInlineDebugId(jsPath, map.decoded);
      results.push({
        jsPath,
        map,
        mapPath,
        injected: r.wasInjected,
        debugId: r.debugId,
        injectedMapContent: r.injectedMapContent,
      });
    }
  }
  return results;
}

/**
 * Read the debug IDs that discovered pairs already carry, without changing
 * any file. Used by `sourcemap upload --no-rewrite`, which uploads the files
 * as-is but must still send the IDs a bundler or an earlier `inject` wrote.
 * A file with no comment and no map ID may still register one at runtime;
 * that ID is sent, as `inject` would reuse it.
 *
 * @param pairs - Pairs from {@link discoverFilePairs}
 * @returns One result per pair, with `injected: false` and `debugId` set to
 *   the existing ID, or `""` when the pair carries none
 */
export async function readExistingDebugIds(
  pairs: FilePair[],
): Promise<InjectResult[]> {
  return await mapBounded(
    pairs,
    async ({ jsPath, map }): Promise<InjectResult> => {
      const jsBytes = await readFile(jsPath);
      const js = jsBytes.toString("utf-8");
      const existing = await readPairDebugId(js, map);
      const registered =
        existing || isLikelyBinary(jsBytes)
          ? undefined
          : readRegisteredDebugId(js);
      return {
        jsPath,
        map,
        mapPath: map.kind === "external" ? map.mapPath : undefined,
        injected: false,
        debugId: existing ?? registered ?? "",
      };
    },
    CONCURRENCY_LIMIT,
  );
}

/**
 * Read the debug ID a pair already carries: the JS `//# debugId=` comment,
 * else the sourcemap's `debug_id` / `debugId`. The same precedence
 * {@link injectDebugId} uses, so a dry run and `--no-rewrite` report the ID
 * a real injection would keep.
 */
async function readPairDebugId(
  js: string,
  map: MapSource,
): Promise<string | undefined> {
  return readJsDebugId(js) ?? (await readMapDebugId(map));
}

/**
 * Read a debug ID already present on a discovered sourcemap, if any.
 *
 * Non-fatal: an unreadable or malformed map yields `undefined`, so callers
 * fall through to minting a content-derived ID exactly as before.
 *
 * @param map - The discovered sourcemap location
 * @returns The map's debug ID, or `undefined` when it carries none
 */
async function readMapDebugId(map: MapSource): Promise<string | undefined> {
  if (map.kind === "inline") {
    return readSourcemapDebugId(map.decoded.map);
  }
  try {
    return readSourcemapDebugId(
      JSON.parse(await readFile(map.mapPath, "utf-8")),
    );
  } catch (err) {
    log.warn(
      `could not read a debug ID from ${map.mapPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return;
  }
}

/** A discovered JS + sourcemap pair. */
export type FilePair = { jsPath: string; map: MapSource };

/**
 * Classification of a parsed `sourceMappingURL` directive.
 *
 * - `external`: a file path (relative or convention-based).
 * - `inline`: a base64 `data:` URL embedding the sourcemap.
 * - `remote`: an `http(s)://` URL.
 */
export type SourceMappingDirective = {
  kind: "external" | "inline" | "remote";
  /** The directive value (path or data/remote URL). */
  value: string;
};

/**
 * Maximum bytes to scan backward when locating the `sourceMappingURL`
 * directive. Inline data URLs embed the whole sourcemap, so the directive
 * line can be multiple megabytes; we must read it in full to rewrite it in
 * place. The cap guards against pathological single-line files while
 * comfortably covering real-world inline maps.
 */
const MAX_DIRECTIVE_SCAN_BYTES = 64 * 1024 * 1024;

/** Size of each backward read chunk. */
const DIRECTIVE_CHUNK_BYTES = 64 * 1024;

const NEWLINE = 0x0a; // "\n"
const CARRIAGE_RETURN = 0x0d; // "\r"

/**
 * Iterate the lines of a buffer from the end toward the start.
 *
 * Yields each line as a subarray (without the delimiting `\n`). A single
 * trailing newline at the very end is ignored so the first yielded line is
 * the last non-empty line.
 */
function* linesFromEnd(buf: Buffer): Generator<Buffer> {
  let end = buf.length;
  // Ignore one trailing newline (and CR) at EOF.
  if (end > 0 && buf[end - 1] === NEWLINE) {
    end -= 1;
    if (end > 0 && buf[end - 1] === CARRIAGE_RETURN) {
      end -= 1;
    }
  }
  while (end > 0) {
    const nlIdx = buf.lastIndexOf(NEWLINE, end - 1);
    const start = nlIdx + 1;
    yield buf.subarray(start, end);
    if (nlIdx === -1) {
      return;
    }
    end = nlIdx;
  }
}

/**
 * Read the tail of a file as a Buffer, scanning backward from EOF until the
 * `sourceMappingURL` directive line is captured in full (or the scan cap is
 * hit).
 *
 * A `sourceMappingURL` directive is always a single line, and base64 data
 * contains no newlines, so even a multi-megabyte inline data URL is a single
 * line. The authoritative directive is at (or near) the end of the file, but
 * may be followed by trailing content (an injected `//# debugId=` comment,
 * blank lines, a license banner, etc.) — so we read enough of the tail to
 * contain it.
 *
 * Returns the full buffered tail; callers locate the directive within it via
 * {@link findSourceMappingDirective}. To keep allocation linear, chunks are
 * accumulated without concatenation; we concatenate and re-scan **only** after
 * reading a chunk that contains a newline (a new line boundary may complete a
 * directive line). For a large inline map — a single newline-free line — this
 * means a single concat once the chunk holding the line's start is read,
 * rather than a quadratic concat-per-chunk.
 */
async function readDirectiveTail(filePath: string): Promise<Buffer> {
  const fh = await open(filePath, "r");
  try {
    const fileSize = (await fh.stat()).size;
    if (fileSize === 0) {
      return Buffer.alloc(0);
    }
    const chunks: Buffer[] = [];
    let collected = 0;
    let end = fileSize;
    while (end > 0 && collected < MAX_DIRECTIVE_SCAN_BYTES) {
      const readSize = Math.min(DIRECTIVE_CHUNK_BYTES, end);
      const offset = end - readSize;
      const buf = Buffer.alloc(readSize);
      // oxlint-disable-next-line no-await-in-loop -- reads the file backwards into one reused buffer
      await fh.read(buf, 0, readSize, offset);
      chunks.unshift(buf);
      collected += readSize;
      end = offset;

      // A directive line is only "complete" once its leading newline is
      // buffered. Re-scanning is worthwhile only when the chunk we just read
      // introduced a new line boundary — otherwise (mid-blob of a giant inline
      // line) there is nothing new to find. This keeps allocation linear.
      if (buf.indexOf(NEWLINE) !== -1) {
        const combined = Buffer.concat(chunks);
        if (findSourceMappingDirective(combined)) {
          return combined;
        }
      }
    }
    return Buffer.concat(chunks);
  } finally {
    await fh.close();
  }
}

/**
 * Find and parse the authoritative `sourceMappingURL` directive within a
 * buffered file tail.
 *
 * Scans lines from the end and returns the **last** `sourceMappingURL`
 * directive (the source map spec says the last directive wins). Trailing
 * content after the directive — an injected `//# debugId=` comment, blank
 * lines, license banners, or other code — does not prevent discovery.
 *
 * Note: the first line yielded by {@link linesFromEnd} may be truncated if its
 * start is not yet buffered, but `parseSourceMappingDirective` requires the
 * line to *begin* with the directive marker, so a partially-buffered directive
 * line simply doesn't match until {@link readDirectiveTail} has read far
 * enough back to include its start.
 */
function findSourceMappingDirective(
  tail: Buffer,
): SourceMappingDirective | undefined {
  for (const line of linesFromEnd(tail)) {
    const directive = parseSourceMappingDirective(line);
    if (directive) {
      return directive;
    }
  }
  return;
}

/** Whether `buf` contains the ASCII `prefix` starting at byte offset `from`. */
function bytesStartsWith(buf: Buffer, prefix: string, from: number): boolean {
  if (from + prefix.length > buf.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i += 1) {
    if (buf[from + i] !== prefix.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/** Skip ASCII spaces/tabs starting at `from`; returns the new index. */
function skipSpaces(buf: Buffer, from: number): number {
  let i = from;
  while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x09)) {
    i += 1;
  }
  return i;
}

/**
 * Parse a `sourceMappingURL` directive from a single line (as bytes).
 *
 * Matches `//# sourceMappingURL=<value>` or `//@ sourceMappingURL=<value>`
 * with optional single spaces around the marker, tolerating a trailing CR.
 * Operates at the byte level so multi-megabyte inline lines are not converted
 * to strings until the (short) value is extracted.
 *
 * Whitespace handling matches real bundler output (esbuild/webpack/rollup/
 * terser); the pathological arbitrary-whitespace cases the old regex allowed
 * are intentionally not supported.
 *
 * @returns The classified directive, or `undefined` when the line is not a
 *   `sourceMappingURL` directive.
 */
export function parseSourceMappingDirective(
  line: Buffer,
): SourceMappingDirective | undefined {
  // Trim trailing whitespace/CR at the byte level.
  let endIdx = line.length;
  while (
    endIdx > 0 &&
    (line[endIdx - 1] === 0x20 ||
      line[endIdx - 1] === 0x09 ||
      line[endIdx - 1] === CARRIAGE_RETURN ||
      line[endIdx - 1] === NEWLINE)
  ) {
    endIdx -= 1;
  }

  let i = 0;
  i = skipSpaces(line, i);
  // Require "//" then "#" or "@".
  if (!bytesStartsWith(line, "//", i)) {
    return;
  }
  i += 2;
  const marker = line[i];
  if (marker !== 0x23 /* # */ && marker !== 0x40 /* @ */) {
    return;
  }
  i += 1;
  i = skipSpaces(line, i);
  if (!bytesStartsWith(line, "sourceMappingURL", i)) {
    return;
  }
  i += "sourceMappingURL".length;
  i = skipSpaces(line, i);
  if (line[i] !== 0x3d /* = */) {
    return;
  }
  i += 1;
  i = skipSpaces(line, i);
  if (i >= endIdx) {
    return;
  }

  const value = line.toString("utf-8", i, endIdx);
  let kind: SourceMappingDirective["kind"] = "external";
  if (isInlineSourcemapUrl(value)) {
    kind = "inline";
  } else if (isRemoteUrl(value)) {
    kind = "remote";
  }
  return { kind, value };
}

/**
 * Extract and classify the authoritative `sourceMappingURL` directive from a
 * JS file.
 *
 * Reads the file tail (where the directive lives, possibly followed by an
 * injected `//# debugId=` comment) and parses the directive. Returns
 * `undefined` when no directive is present or the file cannot be read.
 */
async function extractSourceMappingDirective(
  jsPath: string,
): Promise<SourceMappingDirective | undefined> {
  try {
    const tail = await readDirectiveTail(jsPath);
    return findSourceMappingDirective(tail);
  } catch (error) {
    log.debug(`failed to read directive tail from ${jsPath}`, error);
    return;
  }
}

/**
 * Check if a file exists and is a regular file.
 */
async function fileExists(path: string): Promise<boolean> {
  try {
    const s = await stat(path);
    return s.isFile();
  } catch (error) {
    log.debug(`stat failed for ${path}`, error);
    return false;
  }
}

/**
 * Find the companion sourcemap for a JS file.
 *
 * Resolution order:
 * 1. Convention: `<jsPath>.map` on disk → external
 * 2. `//# sourceMappingURL=<value>` directive in the JS file:
 *    - inline `data:` URL → decoded inline map (non-fatal on decode failure)
 *    - relative file reference → external
 *    - remote `http(s)://` URL → skipped
 *
 * @returns A {@link MapSource} if a sourcemap is found, undefined otherwise.
 */
async function findCompanionMap(
  jsPath: string,
): Promise<MapSource | undefined> {
  // Fast path: convention-based naming (most bundlers use this)
  const conventionPath = `${jsPath}.map`;
  if (await fileExists(conventionPath)) {
    return { kind: "external", mapPath: conventionPath };
  }

  // Slow path: parse the authoritative sourceMappingURL directive.
  const directive = await extractSourceMappingDirective(jsPath);
  if (!directive) {
    return;
  }

  // Inline data: URL — decode and inject in place. Decode failures are
  // non-fatal: bundled terser/babel output can contain template literals
  // that look like inline sourcemap directives but are not valid base64 JSON.
  if (directive.kind === "inline") {
    const decoded = tryDecodeInlineSourcemap(directive.value);
    if (!decoded) {
      log.warn(
        `skipping ${jsPath}: inline sourcemap is not valid base64 JSON; leaving file unmodified`,
      );
      return;
    }
    return { kind: "inline", jsPath, decoded };
  }

  // Skip remote URLs (http/https) — can't inject into remote maps.
  if (directive.kind === "remote") {
    log.debug(`skipping remote sourcemap URL in ${jsPath}: ${directive.value}`);
    return;
  }

  // External relative reference. Strip query strings and fragments
  // (e.g. "app.js.map?v=abc123") that bundlers like Vite/Rollup may append.
  // indexOf returns -1 when no delimiter is found, and slice(0, -1) would
  // chop the last char — so only slice when the delimiter actually exists.
  let cleanUrl = directive.value;
  const qIdx = cleanUrl.indexOf("?");
  if (qIdx !== -1) {
    cleanUrl = cleanUrl.slice(0, qIdx);
  }
  const hIdx = cleanUrl.indexOf("#");
  if (hIdx !== -1) {
    cleanUrl = cleanUrl.slice(0, hIdx);
  }

  // Resolve relative path against the JS file's directory
  const jsDir = dirname(jsPath);
  const resolvedMapPath = resolvePath(jsDir, cleanUrl);
  if (await fileExists(resolvedMapPath)) {
    return { kind: "external", mapPath: resolvedMapPath };
  }

  return;
}

/**
 * Recursively discover JS files with companion .map files.
 *
 * Uses the shared `walkFiles` engine from `src/lib/scan/` for
 * directory traversal. Sourcemap injection targets build output
 * directories — so we:
 *
 * - Disable `respectGitignore` (build outputs like `dist/` are
 *   typically gitignored; the walker would otherwise prune them).
 * - Skip dotfiles + `node_modules` only (via `SOURCEMAP_SKIP_DIRS`);
 *   the walker's `DEFAULT_SKIP_DIRS` is too broad — it prunes
 *   `dist`/`build`/`.next` etc., which are exactly the dirs users
 *   want to scan into.
 * - Disable the `maxFileSize` cap. The walker defaults to 256 KB,
 *   but webpack / rollup / Next.js bundles routinely exceed that.
 *   The old hand-rolled `readdir` loop had no size limit; silently
 *   dropping large JS files would skip debug-ID injection on the
 *   exact bundles users care about most.
 */
export const SOURCEMAP_SKIP_DIRS: readonly string[] = [NODE_MODULES_DIRNAME];

/**
 * Build an `ignore` matcher from user-provided patterns and/or
 * ignore-file paths. Returns `undefined` when no patterns are active.
 *
 * @throws {ValidationError} If an ignore file does not exist.
 */
export async function buildIgnoreMatcher(
  patterns?: readonly string[],
  ignoreFilePaths?: string | readonly string[],
): Promise<ReturnType<typeof ignore> | undefined> {
  const hasPatterns = patterns !== undefined && patterns.length > 0;
  const files =
    typeof ignoreFilePaths === "string"
      ? [ignoreFilePaths]
      : (ignoreFilePaths ?? []);
  if (!hasPatterns && files.length === 0) {
    return;
  }
  const ig = ignore();
  if (hasPatterns) {
    ig.add([...patterns]);
  }
  for (const content of await Promise.all(files.map(readIgnoreFile))) {
    ig.add(content);
  }
  return ig;
}

/**
 * Read one `--ignore-file`.
 *
 * @throws {ValidationError} If the file does not exist.
 */
async function readIgnoreFile(ignoreFilePath: string): Promise<string> {
  try {
    return await readFile(ignoreFilePath, "utf-8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new ValidationError(
        `Ignore file '${ignoreFilePath}' does not exist.`,
        "ignore-file",
      );
    }
    throw err;
  }
}

/**
 * Read-only discovery pass — returns the list of JS + sourcemap pairs
 * without injecting debug IDs. Used as a pre-check by the upload
 * command so the directory isn't mutated when the upload won't
 * proceed (empty dir, missing credentials, etc.).
 */
export async function discoverFilePairs(
  dir: string,
  extensions: Set<string> = DEFAULT_EXTENSIONS,
  ignoreMatcher?: ReturnType<typeof ignore>,
  include?: PathFilter,
): Promise<FilePair[]> {
  // `walkFiles` requires an absolute cwd. CLI callers pass
  // user-supplied positional args like `./dist` directly through to
  // `injectDirectory`, so we resolve here rather than push the
  // requirement up to every caller.
  const absDir = resolvePath(dir);
  const pairs: FilePair[] = [];
  for await (const entry of walkFiles({
    cwd: absDir,
    extensions,
    alwaysSkipDirs: SOURCEMAP_SKIP_DIRS,
    hidden: include !== undefined,
    respectGitignore: false,
    maxFileSize: Number.POSITIVE_INFINITY,
  })) {
    const rel = relativePosix(absDir, entry.absolutePath);
    if (ignoreMatcher?.ignores(rel)) {
      continue;
    }
    const map = await findCompanionMap(entry.absolutePath);
    if (!(map && isMapInsideDir(map, absDir, entry.absolutePath))) {
      continue;
    }
    if (
      include &&
      !include(rel) &&
      !(map.kind === "external" && include(relativePosix(absDir, map.mapPath)))
    ) {
      continue;
    }
    pairs.push({ jsPath: entry.absolutePath, map });
  }
  return pairs;
}

/**
 * Whether a resolved {@link MapSource} is safe to include — i.e. an external
 * map resolves inside the upload directory.
 *
 * Guards against `sourceMappingURL` directives that resolve outside the
 * upload directory (e.g. `"../../other/app.js.map"`). Convention-based maps
 * (`foo.js.map`) are always adjacent and inline maps live inside the JS file,
 * so both are inherently in-dir. The check is segment-aware, so `/dist`
 * does not contain `/dist-backup`.
 */
function isMapInsideDir(
  map: MapSource,
  absDir: string,
  jsPath: string,
): boolean {
  if (map.kind === "inline") {
    return true;
  }
  if (isPathInside(absDir, map.mapPath)) {
    return true;
  }
  log.debug(
    `skipping sourcemap outside directory: ${map.mapPath} (resolved from ${jsPath})`,
  );
  return false;
}

/**
 * Throw {@link ValidationError} if `dir` doesn't exist or isn't a
 * readable directory. Distinct messages per failure mode so the user
 * gets a useful pointer instead of "no sourcemaps found".
 */
export async function assertDirectoryReadable(dir: string): Promise<void> {
  try {
    const s = await stat(dir);
    if (!s.isDirectory()) {
      throw new ValidationError(
        `Path '${dir}' is not a directory.`,
        "directory",
      );
    }
  } catch (err) {
    if (err instanceof ValidationError) {
      throw err;
    }
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new ValidationError(
        `Directory '${dir}' does not exist.`,
        "directory",
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ValidationError(
      `Cannot read directory '${dir}': ${msg}`,
      "directory",
    );
  }
}

/**
 * Counts of JS and `.map` files in a directory, used by
 * {@link buildEmptyDiscoveryError} to tailor the zero-pairs error.
 */
export type DiscoveryDiagnostic = {
  jsFiles: number;
  mapFiles: number;
  /**
   * `.wasm` modules found, excluding DWARF companions. Filled in by
   * `addWasmDiscoveryCounts`; absent when only JS was scanned.
   */
  wasmFiles?: number;
  /** `.wasm.map` files found. */
  wasmMaps?: number;
};

/**
 * Count JS and `.map` files in a single walker pass. Only called on
 * the zero-pairs error path.
 */
export async function diagnoseEmptyDiscovery(
  dir: string,
  options: InjectDirectoryOptions = {},
): Promise<DiscoveryDiagnostic> {
  // Build one set covering JS extensions + `.map` so the walker visits
  // both in a single pass.
  const extensions = options.extensions
    ? new Set(options.extensions.map((e) => (e.startsWith(".") ? e : `.${e}`)))
    : new Set(DEFAULT_EXTENSIONS);
  extensions.add(".map");

  const absDir = resolvePath(dir);
  let jsFiles = 0;
  let mapFiles = 0;
  for await (const entry of walkFiles({
    cwd: absDir,
    extensions,
    alwaysSkipDirs: SOURCEMAP_SKIP_DIRS,
    hidden: options.include !== undefined,
    respectGitignore: false,
    maxFileSize: Number.POSITIVE_INFINITY,
  })) {
    const isMap = entry.absolutePath.endsWith(".map");
    const rel = relativePosix(absDir, entry.absolutePath);
    // Discovery skips ignored files, so counting them would describe files
    // the command never considered.
    if (options.ignoreMatcher?.ignores(rel)) {
      continue;
    }
    if (options.include) {
      const matched =
        options.include(rel) ||
        (isMap && options.include(rel.slice(0, -".map".length)));
      if (!matched) {
        continue;
      }
    }
    if (isMap) {
      mapFiles += 1;
    } else {
      jsFiles += 1;
    }
  }
  return { jsFiles, mapFiles };
}

/**
 * Read-only resolution result for a single JavaScript file, produced by
 * {@link resolveDirectorySourcemaps}. Mirrors the legacy `sentry-cli
 * sourcemaps resolve` diagnostic output without mutating any files.
 */
export type SourcemapResolution = {
  /** Absolute path to the JavaScript file. */
  jsPath: string;
  /**
   * Absolute path to the resolved companion sourcemap, or `undefined`
   * when no external `.map` file could be located on disk.
   */
  mapPath?: string | undefined;
  /**
   * Raw value of the last `//# sourceMappingURL=` directive in the file,
   * or `undefined` when no directive is present.
   */
  sourceMappingUrl?: string | undefined;
  /**
   * True when the `sourceMappingURL` is an inline `data:` URL (embedded
   * base64 sourcemap) rather than an external file reference.
   */
  inline: boolean;
  /**
   * True when the `sourceMappingURL` is a remote `http(s)://` reference.
   */
  remote: boolean;
  /**
   * The embedded `//# debugId=<uuid>` value, or `undefined` when the
   * file has not been injected yet.
   */
  debugId?: string | undefined;
};

/**
 * Byte-wise (code-unit) comparison of two strings for `Array.prototype.sort`.
 *
 * Used to order discovered paths deterministically without the locale-dependent
 * (and slower) `localeCompare`. Returns a negative, zero, or positive number.
 *
 * @param a - First string
 * @param b - Second string
 * @returns `-1` if `a < b`, `1` if `a > b`, `0` if equal
 */
function compareByteWise(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

/**
 * Read-only diagnostic pass over a build directory.
 *
 * For every discovered JavaScript file this reports how its sourcemap
 * resolves (convention `<name>.map`, an external `sourceMappingURL`
 * directive, an inline `data:` URL, or none) and whether a Sentry debug
 * ID has been injected. Unlike {@link discoverFilePairs}, files **without**
 * a companion map are still included so the user can see what is missing.
 *
 * Never mutates files — this powers `sentry sourcemap resolve`.
 *
 * @param dir - Directory to scan (resolved to an absolute path internally)
 * @param extensions - JS extensions to consider
 * @param ignoreMatcher - Optional gitignore-style matcher
 * @returns One {@link SourcemapResolution} per JS file, sorted by path
 */
export async function resolveDirectorySourcemaps(
  dir: string,
  extensions: Set<string> = DEFAULT_EXTENSIONS,
  ignoreMatcher?: ReturnType<typeof ignore>,
): Promise<SourcemapResolution[]> {
  const absDir = resolvePath(dir);
  const results: SourcemapResolution[] = [];
  for await (const entry of walkFiles({
    cwd: absDir,
    extensions,
    alwaysSkipDirs: SOURCEMAP_SKIP_DIRS,
    hidden: false,
    respectGitignore: false,
    maxFileSize: Number.POSITIVE_INFINITY,
  })) {
    const jsPath = entry.absolutePath;
    if (ignoreMatcher) {
      const rel = relative(absDir, jsPath).replaceAll("\\", "/");
      if (ignoreMatcher.ignores(rel)) {
        continue;
      }
    }

    const directive = await extractSourceMappingDirective(jsPath);
    const sourceMappingUrl = directive?.value;
    const inline = directive?.kind === "inline";
    const remote = directive?.kind === "remote";
    const map = await findCompanionMap(jsPath);
    const mapPath = map?.kind === "external" ? map.mapPath : undefined;

    let debugId: string | undefined;
    try {
      const js = await readFile(jsPath, "utf-8");
      debugId = readJsDebugId(js);
    } catch (err) {
      log.debug(`failed to read JS file for debug ID: ${jsPath}`, err);
    }
    // No comment in the JS: the linked map may still carry the ID a bundler
    // plugin stamped at build time, which injection would adopt rather than
    // replace.
    if (!debugId && map) {
      debugId = await readMapDebugId(map);
    }

    results.push({
      jsPath,
      mapPath,
      sourceMappingUrl,
      inline,
      remote,
      debugId,
    });
  }

  // Byte-wise comparison is sufficient and stable for filesystem paths; the
  // locale-aware `localeCompare` is unnecessary (and slower) here. Matches the
  // plain `.sort()` used for paths in `upload.ts`.
  results.sort((a, b) => compareByteWise(a.jsPath, b.jsPath));
  return results;
}

/** Next.js build output: any path with a `.next` directory segment. */
const NEXT_DIST_DIR_RE = /(?:^|\/)\.next(?:\/|$)/;

/** Next.js server output, whose sourcemaps have separate switches. */
const NEXT_SERVER_DIR_RE = /(?:^|\/)\.next\/server(?:\/|$)/;

/**
 * How to make the bundler that built `dir` emit sourcemaps.
 *
 * Nearly every zero-pairs report comes from `@sentry/nextjs`, which uploads
 * `.next/server` and `.next/static/...`. The Vite and webpack settings do not
 * apply there, so Next.js output gets its own advice (CLI-1FN).
 */
function sourcemapSettingHint(dir: string): string {
  const posixDir = dir.replaceAll("\\", "/");
  if (NEXT_SERVER_DIR_RE.test(posixDir)) {
    return (
      "For Next.js server output, check that next.config does not turn " +
      "server sourcemaps off, e.g. a custom `webpack()` that sets " +
      "`config.devtool`, or `experimental.serverSourceMaps: false`."
    );
  }
  if (NEXT_DIST_DIR_RE.test(posixDir)) {
    return (
      "For Next.js, remove `productionBrowserSourceMaps: false` from " +
      "next.config (`withSentryConfig` turns it on), or set " +
      "`sourcemaps.disable: true` in `withSentryConfig` to skip the upload."
    );
  }
  return (
    "For Vite/Astro: `vite.environments.client.build.sourcemap: 'hidden'`. " +
    "For webpack: `devtool: 'hidden-source-map'`."
  );
}

/**
 * Build an actionable error for the zero-pairs case, tailored to
 * which side of the JS/map pairing is missing.
 */
export function buildEmptyDiscoveryError(
  dir: string,
  diag: DiscoveryDiagnostic,
): ValidationError {
  const { jsFiles, mapFiles } = diag;
  const wasmFiles = diag.wasmFiles ?? 0;
  const wasmMaps = diag.wasmMaps ?? 0;
  // A wasm-only build directory: the JS advice would send the user to a
  // bundler setting that has nothing to do with their toolchain.
  if (jsFiles === 0 && mapFiles === 0 && wasmFiles > 0 && wasmMaps === 0) {
    return new ValidationError(
      `Found ${wasmFiles} .wasm file(s) in '${dir}' but no companion ` +
        ".wasm.map files. Your build is not emitting wasm sourcemaps: " +
        "compile with `-gsource-map` (Emscripten). Pass --allow-empty " +
        "to suppress.",
      "directory",
    );
  }
  // Wasm maps with no module beside them: the debug ID comes from the
  // module's `build_id`, so the map alone is not uploadable.
  if (jsFiles === 0 && mapFiles === 0 && wasmMaps > 0 && wasmFiles === 0) {
    return new ValidationError(
      `Found ${wasmMaps} .wasm.map file(s) in '${dir}' but no .wasm ` +
        "modules. A wasm sourcemap is matched to its module's build_id, so " +
        "the .wasm file must sit beside it — point the command at your " +
        "build output. Pass --allow-empty to suppress.",
      "directory",
    );
  }
  // Both sides exist but no filename pairs them, so the pairing rule is the
  // fix, not the build flags.
  if (jsFiles === 0 && mapFiles === 0 && wasmFiles > 0 && wasmMaps > 0) {
    return new ValidationError(
      `Found ${wasmFiles} .wasm and ${wasmMaps} .wasm.map file(s) in ` +
        `'${dir}' but none pair up. A wasm sourcemap must be named ` +
        "`<module>.wasm.map` and sit beside `<module>.wasm`. Pass " +
        "--allow-empty to suppress.",
      "directory",
    );
  }
  if (jsFiles === 0 && mapFiles === 0) {
    return new ValidationError(
      `Directory '${dir}' contains no JS or sourcemap files. ` +
        "Check the path points at your build output, or pass " +
        "--allow-empty to suppress this error.",
      "directory",
    );
  }
  if (jsFiles > 0 && mapFiles === 0) {
    return new ValidationError(
      `Found ${jsFiles} JS file(s) in '${dir}' but no companion .map ` +
        "files. Your bundler is not emitting sourcemaps. " +
        `${sourcemapSettingHint(dir)} Pass --allow-empty to suppress.`,
      "directory",
    );
  }
  if (mapFiles > 0 && jsFiles === 0) {
    return new ValidationError(
      `Found ${mapFiles} .map file(s) in '${dir}' but no companion JS ` +
        "files. Ensure your build emits both JS and maps to the same " +
        "directory. Pass --allow-empty to suppress.",
      "directory",
    );
  }
  return new ValidationError(
    `Found ${jsFiles} JS and ${mapFiles} .map file(s) in '${dir}' but ` +
      "no JS file has a sourcemap: none has a sibling `<name>.map` or a " +
      "`//# sourceMappingURL=` comment pointing at a map in this " +
      `directory. ${sourcemapSettingHint(dir)} Pass --allow-empty to ` +
      "suppress.",
    "directory",
  );
}
