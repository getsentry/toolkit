/**
 * Debug information file scanning and filtering.
 *
 * Walks files and directories for debug information files, parses each via the
 * bundled `symbolic` WASM module, and applies the `debug-file upload` filter
 * rules (`--type`, `--id`, `--no-debug`/`--no-unwind`/`--no-sources`). The pure
 * filter predicates ({@link objectPassesFilters}, {@link normalizeDebugId}) are
 * separated from the I/O ({@link scanPaths}, {@link prepareDifs}) so the matching
 * logic can be property-tested without touching the filesystem.
 *
 * `.zip` archives encountered during a scan are expanded in memory (see
 * {@link ./zip.js}) and their entries run through the same filter pipeline,
 * unless ZIP scanning is disabled via {@link PrepareDifsOptions.scanZips}.
 *
 * Type matching maps the user-facing `--type` value to the canonical object
 * file format reported by the parser (e.g. `dsym`/`macho` → `macho`,
 * `jvm` → `sourcebundle`). This is format-level matching: `--type dsym` and
 * `--type macho` are equivalent here, and the feature filters narrow further.
 */

import { createHash } from "node:crypto";
import { open, readFile, stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import type { DifContent, DifFile } from "../api/debug-files.js";
import { stringifyUnknown, ValidationError } from "../errors.js";
import { formatBytes } from "../formatters/numbers.js";
import { logger } from "../logger.js";
import { type WalkEntry, walkFiles } from "../scan/index.js";
import {
  type DifObjectFile,
  type DifObjectInfo,
  extractEmbeddedPpdb,
  peekFormat,
  splitDebugFile,
} from "./index.js";
import { PROBED_FORMATS, probeDebugFile, sha1File } from "./probe.js";
import { type ShaderInfo, ShaderManifestCache } from "./shader-manifest.js";
import { DEFAULT_MAX_ZIP_TOTAL_SIZE, readZipDifEntries } from "./zip.js";
import { wasmSourceMapPath } from "./wasm-sourcemap.js";

const log = logger.withTag("dif.scan");

/**
 * Nil debug id (hyphenated UUID form). An object whose debug id starts with
 * this carries no real identifier and cannot be symbolicated, so it is never
 * uploadable. PE/PDB ids may append an `-<age>` suffix, hence prefix matching.
 */
const NIL_DEBUG_ID_PREFIX = "00000000-0000-0000-0000-000000000000";

/**
 * Map of accepted `--type` values to the canonical object file format the
 * parser reports. Multiple type aliases can map to the same format.
 */
const TYPE_TO_FORMAT: Readonly<Record<string, string>> = {
  dsym: "macho",
  macho: "macho",
  elf: "elf",
  pe: "pe",
  pdb: "pdb",
  portablepdb: "portablepdb",
  wasm: "wasm",
  breakpad: "breakpad",
  sourcebundle: "sourcebundle",
  jvm: "sourcebundle",
  dxil: "dxil",
};

/** Header every DXIL container (a compiled shader written by DXC) starts with. */
const DXIL_HEADER = Buffer.from("DXBC", "ascii");

/** A DXIL file is named after its 32-hex compiler hash, which is its debug id. */
const BARE_HEX32_RE = /^[0-9a-f]{32}$/;

/** Accepted `--type` filter values. */
export const VALID_DIF_TYPES: readonly string[] = Object.keys(TYPE_TO_FORMAT);

/** Resolved filter set applied to each parsed object. */
export type DifFilters = {
  /** Accepted file formats (canonical names), or `undefined` for any. */
  formats?: Set<string> | undefined;
  /** Accepted debug ids (normalized), or `undefined` for any. */
  ids?: Set<string> | undefined;
  /** Whether a symbol table satisfies the feature requirement. */
  symtab: boolean;
  /** Whether debug info satisfies the feature requirement. */
  debug: boolean;
  /** Whether unwind info satisfies the feature requirement. */
  unwind: boolean;
  /** Whether embedded/referenced sources satisfy the feature requirement. */
  sources: boolean;
};

/** Flag inputs used to build a {@link DifFilters}. */
export type DifFilterOptions = {
  /** Repeatable `--type` values (e.g. `dsym`, `elf`). */
  types?: string[] | undefined;
  /** Repeatable `--id` values (debug ids). */
  ids?: string[] | undefined;
  /** `--no-debug`: drop both debug and symbol-table features. */
  noDebug?: boolean | undefined;
  /** `--no-unwind`: drop unwind features. */
  noUnwind?: boolean | undefined;
  /** `--no-sources`: drop source features. */
  noSources?: boolean | undefined;
};

/** A debug information file that passed filtering, ready to upload. */
export type PreparedDif = {
  /** Filesystem path the file was read from. */
  path: string;
  /**
   * Bytes to upload: the raw file content, or one object's own bytes when the
   * file holds more than one object, such as a slice of a fat Mach-O (each
   * object becomes its own `PreparedDif`). A whole file read from disk is
   * left there (see {@link DifFile}).
   */
  content: DifContent;
  /**
   * Debug id of the object in `content`. This is the same id used as the
   * source bundle's debug id under `--include-sources`.
   */
  debugId?: string;
  /** The object in `content` that passed the filters (for reporting). */
  objects: DifObjectInfo[];
  /** Code id the server cannot derive from the file (DXIL: the Aftermath hash). */
  codeId?: string;
  /** Shader group of a DXIL file, from the manifest next to it. */
  shaderGroup?: string;
  /**
   * Bytes of a WebAssembly module's `<name>.wasm.map` from the same `.zip`.
   * A module on disk has none: its map is read from next to it at upload.
   */
  wasmSourceMap?: Buffer<ArrayBuffer>;
};

/**
 * Normalize a debug id for comparison: trim, lowercase, and strip braces.
 *
 * @param id - A debug id, possibly brace-wrapped or mixed-case.
 * @returns The normalized form.
 */
export function normalizeDebugId(id: string): string {
  const normalized = id.trim().toLowerCase().replace(/[{}]/g, "");
  // A bare 32-hex id (an Apple UUID without hyphens, or a DXIL shader's file
  // stem) is the hyphenated id with the hyphens dropped; compare them as one.
  return BARE_HEX32_RE.test(normalized)
    ? hyphenateHex32(normalized)
    : normalized;
}

/** `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` from 32 hex digits. */
function hyphenateHex32(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Reduce a normalized debug id to its base UUID, dropping any age/appendix
 * suffix. A standard UUID has 5 hyphen-separated groups; PE/PDB ids append a
 * 6th group (`-<age>`).
 */
function baseDebugId(normalized: string): string {
  const parts = normalized.split("-");
  return parts.length > 5 ? parts.slice(0, 5).join("-") : normalized;
}

/** Whether an object carries a real (non-nil) debug id. */
function hasValidDebugId(obj: DifObjectInfo): boolean {
  const id = normalizeDebugId(obj.debugId);
  return id.length > 0 && !id.startsWith(NIL_DEBUG_ID_PREFIX);
}

/** Whether the object's format is one of the requested types (or no filter). */
function formatMatches(
  objFormat: string,
  formats: Set<string> | undefined,
): boolean {
  return !formats || formats.size === 0 || formats.has(objFormat);
}

/**
 * Whether two debug ids refer to the same object, ignoring case, braces, and
 * any PE/PDB age suffix (so a base UUID matches its aged form and vice versa).
 *
 * @param a - First debug id (any casing/form).
 * @param b - Second debug id (any casing/form).
 */
export function debugIdMatches(a: string, b: string): boolean {
  const normA = normalizeDebugId(a);
  const normB = normalizeDebugId(b);
  return normA === normB || baseDebugId(normA) === baseDebugId(normB);
}

/** Whether the object's debug id matches a requested id (or no filter). */
function idMatches(objDebugId: string, ids: Set<string> | undefined): boolean {
  if (!ids || ids.size === 0) {
    return true;
  }
  for (const wanted of ids) {
    if (debugIdMatches(objDebugId, wanted)) {
      return true;
    }
  }
  return false;
}

/** Whether the object carries at least one of the wanted features. */
function featureMatches(obj: DifObjectInfo, filters: DifFilters): boolean {
  return (
    (filters.debug && obj.hasDebugInfo) ||
    (filters.symtab && obj.hasSymbols) ||
    (filters.unwind && obj.hasUnwindInfo) ||
    (filters.sources && obj.hasSources)
  );
}

/**
 * Build a {@link DifFilters} from command flags.
 *
 * `--no-debug` drops both the debug and symbol-table features (matching the
 * legacy `sentry-cli` semantics). At least one feature always remains wanted
 * unless every `--no-*` flag is set, in which case nothing would match.
 *
 * @param options - Raw flag inputs.
 * @returns The resolved filter set.
 * @throws {ValidationError} If a `--type` value is not recognized.
 */
export function buildDifFilters(options: DifFilterOptions): DifFilters {
  let formats: Set<string> | undefined;
  if (options.types && options.types.length > 0) {
    formats = new Set<string>();
    for (const raw of options.types) {
      const type = raw.trim().toLowerCase();
      const format = TYPE_TO_FORMAT[type];
      if (!format) {
        throw new ValidationError(
          `Unknown debug file type '${raw}'. Valid types: ${VALID_DIF_TYPES.join(", ")}`,
          "type",
        );
      }
      formats.add(format);
    }
  }

  let ids: Set<string> | undefined;
  if (options.ids && options.ids.length > 0) {
    ids = new Set(options.ids.map((id) => normalizeDebugId(id)));
  }

  return {
    formats,
    ids,
    symtab: !options.noDebug,
    debug: !options.noDebug,
    unwind: !options.noUnwind,
    sources: !options.noSources,
  };
}

/**
 * Whether a parsed object passes all active filters.
 *
 * An object is included when it (1) has a real debug id, (2) matches the
 * `--type` filter, (3) matches the `--id` filter, and (4) carries at least one
 * wanted feature. Pure and side-effect free.
 *
 * @param obj - The parsed object metadata.
 * @param filters - The resolved filter set.
 */
export function objectPassesFilters(
  obj: DifObjectInfo,
  filters: DifFilters,
): boolean {
  return (
    hasValidDebugId(obj) &&
    formatMatches(obj.fileFormat, filters.formats) &&
    idMatches(obj.debugId, filters.ids) &&
    featureMatches(obj, filters)
  );
}

/**
 * Recursively scan paths for candidate files.
 *
 * Each argument may be a file (kept as-is) or a directory. Directories are
 * walked recursively by the shared, well-tested {@link walkFiles} walker —
 * the same traversal foundation the DSN code-scanner uses. The walker is
 * configured to preserve this command's contract, which differs from the
 * walker's DSN-tuned defaults: debug files are large binaries that typically
 * live in `.gitignore`d build output (`build/`, `target/`, Xcode
 * `DerivedData`), so gitignore handling and the default build-output
 * skip-dirs are disabled, the 256 KB default size cap is lifted (size gating
 * happens later in {@link prepareDifs}, after the cheap format peek, so it can
 * accurately drive `oversizedCount`), and the unused `isBinary` classification
 * is turned off to avoid an extra head-read per file. Symlinks are followed;
 * cycles are detected by the walker via a visited inode set.
 *
 * Duplicate file paths (e.g. overlapping directory arguments, or a file passed
 * both explicitly and reached via a directory walk) are collapsed by absolute
 * path so each file is read and parsed at most once.
 *
 * A path that does not exist (or is unreadable) throws {@link ValidationError}.
 * Failures deep inside a directory tree are swallowed by the walker (a scanned
 * tree legitimately contains many unreadable/odd entries).
 *
 * @param paths - Files and/or directories to scan.
 * @returns File paths in scan order (absolute for walked entries; as-given for
 *   explicit file arguments), de-duplicated by absolute path.
 * @throws {ValidationError} If an explicit path does not exist or cannot be
 *   accessed.
 */
export async function scanPaths(paths: string[]): Promise<string[]> {
  const files: string[] = [];
  const seen = new Set<string>();
  const add = (filePath: string): void => {
    const key = resolve(filePath);
    if (!seen.has(key)) {
      seen.add(key);
      files.push(filePath);
    }
  };

  for (const path of paths) {
    // oxlint-disable-next-line no-await-in-loop -- walks the paths in argument order so the deduplicated file list keeps it
    const info = await statExplicitPath(path);
    if (info.isFile()) {
      add(path);
    } else if (info.isDirectory()) {
      // oxlint-disable-next-line no-await-in-loop -- walks the paths in argument order so the deduplicated file list keeps it
      for await (const entry of walkDebugFileDir(path)) {
        add(entry.absolutePath);
      }
    } else {
      // Sockets, FIFOs, devices, etc. are not debug files — skip them.
      log.debug(`Skipping non-file, non-directory path: ${path}`);
    }
  }

  return files;
}

/**
 * `stat` an explicit, user-supplied path argument, translating filesystem
 * errors into a {@link ValidationError}. Unlike entries discovered deep inside
 * a directory walk (which are silently skipped), a path the user named
 * explicitly must exist and be accessible.
 *
 * @param path - The explicit path argument.
 * @returns The path's `Stats`.
 * @throws {ValidationError} If the path does not exist or cannot be accessed.
 */
async function statExplicitPath(
  path: string,
): Promise<Awaited<ReturnType<typeof stat>>> {
  try {
    return await stat(path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new ValidationError(`Path '${path}' does not exist.`, "path");
    }
    if (code === "EACCES" || code === "EPERM") {
      throw new ValidationError(
        `Path '${path}' is not readable: ${code}.`,
        "path",
      );
    }
    throw new ValidationError(
      `Cannot access path '${path}': ${code ?? "unknown error"}.`,
      "path",
    );
  }
}

/**
 * Walk a directory for every regular file, using the shared {@link walkFiles}
 * walker configured for debug-file scanning.
 *
 * The options intentionally diverge from the walker's DSN-tuned defaults:
 * debug files are large binaries that typically live in `.gitignore`d build
 * output (`build/`, `target/`, Xcode `DerivedData`), so gitignore handling and
 * the default build-output skip-dirs are disabled, the 256 KB default size cap
 * is lifted (size gating happens later in {@link prepareDifs}, after the cheap
 * format peek, so it can accurately drive `oversizedCount`), and the unused
 * `isBinary` classification is turned off to avoid an extra head-read per file.
 * Symlinks are followed; the walker detects cycles via a visited inode set.
 *
 * @param dir - Absolute or relative directory path to walk.
 * @returns An async iterable of every file found beneath `dir`.
 */
function walkDebugFileDir(dir: string): AsyncIterable<WalkEntry> {
  return walkFiles({
    cwd: resolve(dir),
    respectGitignore: false,
    alwaysSkipDirs: [],
    maxFileSize: Number.POSITIVE_INFINITY,
    followSymlinks: true,
    classifyBinary: false,
  });
}

const PEEK_HEADER_BYTES = 4096;

/**
 * The largest file `fs.readFile` reads (2 GiB - 1 byte). Above it, the read
 * fails with `ERR_FS_FILE_TOO_LARGE`, even when the server accepts the file.
 */
const MAX_READABLE_DIF_SIZE = 2 ** 31 - 1;

/** A candidate file's recognised format and total size in bytes. */
type PeekResult = {
  /**
   * The container format detected from the header (canonical name, e.g.
   * `elf`, `macho`, `pe`). Never `unknown` (those return `null`).
   */
  format: string;
  /** Total file size in bytes (from the open descriptor's `stat`). */
  size: number;
};

/**
 * Peek at a file's header bytes for format detection — avoids reading the
 * whole file for large non-DIF data. Also reports the total file size (from
 * the open descriptor, so no extra `stat` syscall) so callers can gate on
 * format and size before fully reading the file. Returns `null` when the file
 * is unreadable, empty, or in an unrecognised format.
 */
async function peekHeader(path: string): Promise<PeekResult | null> {
  try {
    const fd = await open(path, "r");
    try {
      const { size } = await fd.stat();
      const buf = Buffer.alloc(PEEK_HEADER_BYTES);
      const { bytesRead } = await fd.read(buf, 0, PEEK_HEADER_BYTES, 0);
      const header =
        bytesRead < PEEK_HEADER_BYTES
          ? new Uint8Array(buf.subarray(0, bytesRead))
          : new Uint8Array(buf);
      if (header.length === 0) {
        return null;
      }
      const format = detectFormat(header);
      if (format === "unknown") {
        return null;
      }
      return { format, size };
    } finally {
      await fd.close();
    }
  } catch (err) {
    log.debug(`Skipping unreadable file: ${path}`, err);
    return null;
  }
}

/** Outcome of preparing one on-disk candidate file. */
type FileDifResult = {
  difs: PreparedDif[];
  /** A requested file was skipped for exceeding the maximum file size. */
  oversized: boolean;
  /** A requested file was skipped because the parser rejected it. */
  invalid: boolean;
};

/** Options controlling {@link prepareDifs} behavior. */
export type PrepareDifsOptions = {
  /**
   * Maximum size, in bytes, of a file to keep. Files larger than this are
   * skipped with a warning. `0` or omitted means no size gate. Mirrors the
   * legacy `dif_upload` `valid_size` check.
   */
  maxFileSize?: number;
  /**
   * Whether to look inside `.zip` archives for debug files. Defaults to `true`
   * (matching the legacy tool); set to `false` for `--no-zips`. Nested archives
   * are never recursed regardless of this setting.
   */
  scanZips?: boolean;
  /**
   * Cumulative uncompressed-extraction budget per `.zip` archive (and the
   * maximum container size), in bytes. Bounds peak decompression memory.
   * Defaults to {@link DEFAULT_MAX_ZIP_TOTAL_SIZE}; `0` disables the budget.
   */
  maxZipTotalSize?: number;
};

/** Result of {@link prepareDifs}: the uploadable files plus skip telemetry. */
export type PrepareDifsResult = {
  /** The files to upload, each with its matched objects and primary id. */
  prepared: PreparedDif[];
  /**
   * Number of recognised, format-matched **on-disk** debug files skipped solely
   * because they exceeded `maxFileSize`. Lets callers distinguish "nothing
   * found" from "everything found was too large" so they can fail with an
   * accurate message. Oversized entries inside `.zip` archives are deliberately
   * excluded — their format is unknown until decompression, so they warn
   * individually instead of driving this count.
   */
  oversizedCount: number;
  /**
   * Number of **on-disk** files skipped because the parser rejected them even
   * though their header names a requested debug file format, such as a
   * corrupt object or a source bundle with a malformed manifest. Each one is
   * also logged as a warning. Entries inside `.zip` archives warn but are not
   * counted, matching {@link oversizedCount}.
   */
  invalidCount: number;
};

/**
 * Read, parse, and filter candidate files into uploadable debug files.
 *
 * Each candidate is first cheaply inspected via a header-sized read +
 * {@link peekFormat}. Only files whose format is recognised are then fully
 * read and parsed — large non-DIF files (videos, archives) cost only the
 * header I/O and are never fully materialised.
 *
 * After a full read and parse, the file is kept only if at least one
 * contained object passes {@link objectPassesFilters}. Files with no recognised
 * header are skipped silently — a scanned tree contains many non-object files.
 * A recognised file the parser rejects is skipped with a warning and counted
 * in {@link PrepareDifsResult.invalidCount}.
 *
 * @param paths - Candidate file paths (from {@link scanPaths}).
 * @param filters - The resolved filter set.
 * @param options - Optional size gate (see {@link PrepareDifsOptions}).
 * @returns The uploadable files plus the count of size-skipped files
 *   (see {@link PrepareDifsResult}).
 */
export async function prepareDifs(
  paths: string[],
  filters: DifFilters,
  options: PrepareDifsOptions = {},
): Promise<PrepareDifsResult> {
  const prepared: PreparedDif[] = [];
  const maxFileSize = options.maxFileSize ?? 0;
  const scanZips = options.scanZips ?? true;
  const maxZipTotalSize = options.maxZipTotalSize ?? DEFAULT_MAX_ZIP_TOTAL_SIZE;
  const manifests = new ShaderManifestCache();
  let oversizedCount = 0;
  let invalidCount = 0;

  for (const path of paths) {
    // A `.zip` archive is expanded in place; its entries replace the container,
    // which is itself never parsed as a DIF. A non-null result (even empty)
    // means the path was a `.zip` and is fully handled. `null` means "not a
    // zip" — fall through to normal file handling.
    if (scanZips) {
      // oxlint-disable-next-line no-await-in-loop -- zip inputs are inflated in memory; one path at a time keeps one archive in memory
      const zipPrepared = await prepareZipDifs(
        path,
        filters,
        maxFileSize,
        maxZipTotalSize,
      );
      // Oversized zip entries are advisory only — they warn per entry and
      // intentionally do NOT feed `oversizedCount`. That counter gates the
      // command's exit code, and a compressed entry's format is unknown until
      // it is inflated, so it cannot be attributed to the requested `--type`
      // the way the format-accurate on-disk gate below can. Counting them would
      // turn an unrelated oversized asset inside a `.zip` into a false
      // "all matched files too large" failure.
      if (zipPrepared) {
        prepared.push(...zipPrepared);
        continue;
      }
    }

    // oxlint-disable-next-line no-await-in-loop -- zip inputs are inflated in memory; one path at a time keeps one archive in memory
    const { difs, oversized, invalid } = await prepareFileDif(
      path,
      filters,
      maxFileSize,
      manifests,
    );
    if (oversized) {
      oversizedCount += 1;
    }
    if (invalid) {
      invalidCount += 1;
    }
    prepared.push(...difs);
  }

  return { prepared, oversizedCount, invalidCount };
}

/**
 * Peek, format-gate, size-gate, and (when matching) read a single on-disk
 * candidate file into a {@link PreparedDif}.
 *
 * The cheap, header-derivable `--type` (format) filter runs before the size
 * gate so `oversized` is reported only for files of a requested format — an
 * oversized file of an unrequested type never triggers an "all matched files
 * too large" outcome. Per-object `--id`/feature filters require a full parse
 * and run in {@link readMatchedDif}.
 *
 * @param path - The candidate file path.
 * @param filters - The resolved filter set.
 * @param maxFileSize - Size gate in bytes (`0` disables it).
 * @returns The prepared DIFs (main plus any embedded PPDB; empty when none
 *   match) and whether the file was skipped for size or as invalid.
 */
async function prepareFileDif(
  path: string,
  filters: DifFilters,
  maxFileSize: number,
  manifests: ShaderManifestCache,
): Promise<FileDifResult> {
  const peeked = await peekHeader(path);
  if (!peeked) {
    return { difs: [], oversized: false, invalid: false };
  }
  const formatOk = formatMatches(peeked.format, filters.formats);
  // A managed PE keeps its debug info in an embedded Portable PDB. When the
  // filter accepts `portablepdb`, read PE files even if the `pe` format itself
  // is excluded, so the embedded PPDB can still be extracted; difFromBuffer then
  // drops the PE object and keeps only the matching PPDB.
  const readForPpdb =
    peeked.format === "pe" && formatMatches("portablepdb", filters.formats);
  if (!(formatOk || readForPpdb)) {
    return { difs: [], oversized: false, invalid: false };
  }
  // Gate on size before the full read so an oversized file is never buffered.
  const overLimit = maxFileSize > 0 && peeked.size > maxFileSize;
  if (!overLimit && PROBED_FORMATS.has(peeked.format)) {
    const probed = await probeFileDif(
      path,
      peeked.format,
      peeked.size,
      filters,
    );
    if (probed) {
      return probed;
    }
  }
  // Node's readFile also refuses anything over MAX_READABLE_DIF_SIZE, so such a
  // file would otherwise fail the read below and be skipped without a word.
  const tooLarge = overLimit
    ? `exceeds maximum file size ${maxFileSize}`
    : peeked.size > MAX_READABLE_DIF_SIZE
      ? `is over ${formatBytes(MAX_READABLE_DIF_SIZE)}, which the CLI cannot read yet`
      : undefined;
  if (tooLarge) {
    // Oversized drives the command's exit code only for files of a requested
    // format; a PE read solely to extract its PPDB is not itself a requested
    // match, so it must not inflate the oversized count.
    if (formatOk) {
      log.warn(`Skipping ${path}: size ${peeked.size} ${tooLarge}`);
      return { difs: [], oversized: true, invalid: false };
    }
    log.debug(
      `Skipping ${path} for embedded PPDB extraction: size ${peeked.size} ${tooLarge}`,
    );
    return { difs: [], oversized: false, invalid: false };
  }
  // A shader's code id and group come from the manifest next to it.
  const shaderInfo =
    peeked.format === "dxil" ? await manifests.lookup(path) : undefined;
  // readMatchedDif reports an oversized embedded PPDB (of a requested type) so
  // it too drives the exit code, matching the on-disk size gate above. A PE
  // read only for its PPDB is not a requested file, so it is never invalid.
  const result = await readMatchedDif(path, filters, maxFileSize, shaderInfo);
  return { ...result, invalid: result.invalid && formatOk };
}

/**
 * Read a PDB or ELF file's metadata from disk, without loading the file, into
 * its {@link PreparedDif} (empty when it doesn't pass the filters). Returns
 * `null` when the file isn't one {@link probeDebugFile} understands, so the
 * caller falls back to a full parse.
 *
 * @param path - The candidate file path (already size-gated).
 * @param format - Its format from the header peek: `pdb` or `elf`.
 * @param size - Its size in bytes.
 * @param filters - The resolved filter set.
 */
async function probeFileDif(
  path: string,
  format: string,
  size: number,
  filters: DifFilters,
): Promise<FileDifResult | null> {
  let object: DifObjectInfo | null;
  try {
    object = await probeDebugFile(path, format);
  } catch (err) {
    log.debug(`Could not read ${path} without loading it`, err);
    return null;
  }
  if (!object) {
    return null;
  }
  if (!objectPassesFilters(object, filters)) {
    return { difs: [], oversized: false, invalid: false };
  }
  const file: DifFile = { path, size, sha1: await sha1File(path) };
  return {
    difs: [{ path, content: file, debugId: object.debugId, objects: [object] }],
    oversized: false,
    invalid: false,
  };
}

/**
 * Parse an in-memory object buffer into one {@link PreparedDif} per contained
 * object that passes the per-object filters. Returns an empty array when the
 * buffer is empty or has no matching object, and `null` when the parser
 * rejects it. Callers reach this only for a recognised header of a requested
 * format (or a PE read for its embedded PPDB), so a rejection means a broken
 * debug file: it is logged as a warning, like the legacy `sentry-cli` does.
 * Pure (no I/O).
 *
 * Sentry's assemble step rejects a file that holds more than one object, so
 * each object of a multi-object archive (e.g. each slice of a fat dSYM) is
 * prepared as its own file under its own debug id, as the legacy `sentry-cli`
 * does. A single-object file keeps its original bytes.
 *
 * @param displayPath - Path used for naming and logs (an on-disk path or a
 *   synthetic `"<zip>/<entry>"` path).
 * @param content - The object bytes.
 * @param filters - The resolved filter set.
 */
function matchedDifs(
  displayPath: string,
  content: Buffer<ArrayBuffer>,
  filters: DifFilters,
): PreparedDif[] | null {
  if (content.length === 0) {
    return [];
  }

  let files: DifObjectFile[];
  try {
    files = splitDebugFile(new Uint8Array(content));
  } catch (err) {
    log.warn(
      `Skipping invalid debug file ${displayPath}: ${stringifyUnknown(err)}`,
    );
    return null;
  }

  const difs: PreparedDif[] = [];
  for (const { object, data } of files) {
    if (!objectPassesFilters(object, filters)) {
      continue;
    }
    difs.push({
      path: displayPath,
      content:
        files.length === 1
          ? content
          : Buffer.from(data.buffer, data.byteOffset, data.byteLength),
      debugId: object.debugId,
      objects: [object],
    });
  }
  return difs;
}

/**
 * Extract a Portable PDB embedded in a managed PE buffer and return it as a
 * synthetic {@link PreparedDif}, or nothing when there is none, it is filtered
 * out, or it exceeds the size cap.
 *
 * A managed PE's debug info lives entirely in its embedded Portable PDB, so the
 * PE object itself usually carries no debug features and would be dropped by the
 * feature filter. The PPDB is therefore extracted independently of whether the
 * PE passed the filters (mirroring legacy `sentry-cli`), and the standalone PPDB
 * bytes are then run through the same per-object filters as any other file — so
 * it correctly honors `--type portablepdb`, feature, and `--id` filters — and
 * named `<base>.pdb` after the PE. Extraction/decompression errors are swallowed
 * (logged at debug level) so a malformed embed never aborts the scan.
 *
 * @param displayPath - The PE's path (used to derive the `.pdb` name and logs).
 * @param content - The PE object bytes.
 * @param filters - The resolved filter set (applied to the extracted PPDB).
 * @param maxFileSize - Size gate in bytes for the extracted PPDB (`0` disables).
 * @returns The extracted PPDB DIF (if any) and whether it was skipped for
 *   exceeding the size cap while a Portable PDB was a requested type (so the
 *   caller can fold it into the exit-driving oversized count).
 */
function embeddedPpdbDif(
  displayPath: string,
  content: Buffer<ArrayBuffer>,
  filters: DifFilters,
  maxFileSize: number,
): { difs: PreparedDif[]; oversized: boolean } {
  // Only PE images can embed a Portable PDB. Cheap-gate on the header so the
  // vast majority of scanned files (ELF/Mach-O/Breakpad/...) skip the full
  // second parse that extraction would otherwise perform on every buffer.
  if (peekBufferFormat(content) !== "pe") {
    return { difs: [], oversized: false };
  }
  let extracted: ReturnType<typeof extractEmbeddedPpdb>;
  try {
    extracted = extractEmbeddedPpdb(new Uint8Array(content));
  } catch (err) {
    log.debug(
      `Could not extract embedded Portable PDB from ${displayPath}`,
      err,
    );
    return { difs: [], oversized: false };
  }
  if (!extracted) {
    return { difs: [], oversized: false };
  }
  if (maxFileSize > 0 && extracted.ppdb.byteLength > maxFileSize) {
    log.warn(
      `Skipping embedded Portable PDB from ${displayPath}: size ${extracted.ppdb.byteLength} exceeds maximum file size ${maxFileSize}`,
    );
    // Only count toward the oversized total when a Portable PDB is actually a
    // requested type; otherwise it would never have been uploaded anyway, so it
    // must not turn an empty queue into a spurious "files too large" failure.
    return {
      difs: [],
      oversized: formatMatches("portablepdb", filters.formats),
    };
  }
  const ext = extname(displayPath);
  const ppdbPath = `${displayPath.slice(0, displayPath.length - ext.length)}.pdb`;
  return {
    difs: matchedDifs(ppdbPath, Buffer.from(extracted.ppdb), filters) ?? [],
    oversized: false,
  };
}

/**
 * Detect a container format from leading header bytes: DXIL containers, which
 * the object parser does not know, are recognised here; everything else is
 * delegated to {@link peekFormat}.
 */
function detectFormat(header: Uint8Array): string {
  return isDxil(header) ? "dxil" : peekFormat(header);
}

/** Whether the bytes start with the DXIL container header. */
function isDxil(bytes: Uint8Array): boolean {
  return (
    bytes.length >= DXIL_HEADER.length &&
    DXIL_HEADER.equals(bytes.subarray(0, DXIL_HEADER.length))
  );
}

/** Detect the format of an in-memory buffer from its leading header bytes. */
function peekBufferFormat(content: Buffer<ArrayBuffer>): string {
  return detectFormat(new Uint8Array(content.subarray(0, PEEK_HEADER_BYTES)));
}

/**
 * Prepare a DXIL shader binary. Its debug id is the compiler hash the engine
 * uses as the file name; the code id and shader group come from the manifest
 * row, when one was found. Shaders carry none of the symbol/debug/unwind/source
 * features, so only the format and `--id` filters apply.
 */
function dxilDif(
  displayPath: string,
  content: Buffer<ArrayBuffer>,
  filters: DifFilters,
  info?: ShaderInfo,
): PreparedDif[] {
  const stem = basename(displayPath, extname(displayPath)).toLowerCase();
  if (!BARE_HEX32_RE.test(stem)) {
    log.warn(
      `Skipping ${displayPath}: a DXIL file must be named after its 32-hex shader hash`,
    );
    return [];
  }
  // normalizeDebugId hyphenates the stem, so `--id` matches either spelling.
  const debugId = normalizeDebugId(stem);
  if (
    !(formatMatches("dxil", filters.formats) && idMatches(debugId, filters.ids))
  ) {
    return [];
  }
  return [
    {
      path: displayPath,
      content,
      debugId,
      objects: [
        {
          debugId,
          codeId: info?.codeId ?? null,
          arch: "any",
          fileFormat: "dxil",
          kind: "shader",
          hasSymbols: false,
          hasDebugInfo: false,
          hasUnwindInfo: false,
          hasSources: false,
        },
      ],
      ...(info?.codeId ? { codeId: info.codeId } : {}),
      ...(info?.shaderGroup ? { shaderGroup: info.shaderGroup } : {}),
    },
  ];
}

/**
 * Parse an in-memory object buffer into uploadable debug files: one main DIF
 * per matching object (see {@link matchedDifs}) plus, for managed PE
 * assemblies, a separate Portable PDB DIF extracted from the PE. Shared by the
 * on-disk path ({@link readMatchedDif}) and in-memory ZIP entries
 * ({@link difFromCandidateBuffer}).
 *
 * @param displayPath - Path used for naming and logs (an on-disk path or a
 *   synthetic `"<zip>/<entry>"` path).
 * @param content - The object bytes.
 * @param filters - The resolved filter set.
 * @param maxFileSize - Size gate for any extracted embedded PPDB (`0` disables).
 * @returns The prepared DIFs, whether an extracted embedded PPDB of a
 *   requested type was skipped for size, and whether the parser rejected the
 *   buffer.
 */
function difFromBuffer(
  displayPath: string,
  content: Buffer<ArrayBuffer>,
  filters: DifFilters,
  maxFileSize: number,
  shaderInfo?: ShaderInfo,
): FileDifResult {
  if (isDxil(content)) {
    return {
      difs: dxilDif(displayPath, content, filters, shaderInfo),
      oversized: false,
      invalid: false,
    };
  }
  const main = matchedDifs(displayPath, content, filters);
  const ppdb = embeddedPpdbDif(displayPath, content, filters, maxFileSize);
  return {
    difs: [...(main ?? []), ...ppdb.difs],
    oversized: ppdb.oversized,
    invalid: main === null,
  };
}

/**
 * Fully read and parse a single candidate file into uploadable debug files (the
 * main DIF plus any embedded Portable PDB), or an empty result when the file is
 * unreadable, unparseable, empty, or has no matching object. A read failure is
 * logged at debug level; a parse failure warns (see {@link matchedDifs}).
 *
 * A DIF that is the whole file keeps only a {@link DifFile} reference, so a
 * scan of many large files does not hold all of them in memory until the
 * upload reads them again.
 *
 * @param path - The candidate file path (already format- and size-gated).
 * @param filters - The resolved filter set.
 * @param maxFileSize - Size gate for any extracted embedded PPDB (`0` disables).
 * @returns See {@link difFromBuffer}.
 */
async function readMatchedDif(
  path: string,
  filters: DifFilters,
  maxFileSize: number,
  shaderInfo?: ShaderInfo,
): Promise<FileDifResult> {
  let content: Buffer<ArrayBuffer>;
  try {
    content = await readFile(path);
  } catch (err) {
    log.debug(`Skipping unreadable file: ${path}`, err);
    return { difs: [], oversized: false, invalid: false };
  }
  const result = difFromBuffer(path, content, filters, maxFileSize, shaderInfo);
  let file: DifFile | undefined;
  const difs = result.difs.map((dif) => {
    if (dif.content !== content) {
      return dif;
    }
    file ??= {
      path,
      size: content.length,
      sha1: createHash("sha1").update(content).digest("hex"),
    };
    return { ...dif, content: file };
  });
  return { ...result, difs };
}

/**
 * Format-gate and parse an in-memory ZIP entry into uploadable debug files.
 *
 * Applies the cheap, header-derivable `--type` (format) filter before invoking
 * the full parser, mirroring the on-disk peek optimization so non-matching
 * entries are not handed to the WASM parser. PE entries are still parsed when
 * the filter accepts `portablepdb`, so an embedded Portable PDB can be extracted
 * even if the `pe` format itself is excluded. Returns an empty array for
 * unrecognised, non-matching, or non-object entries.
 *
 * @param displayPath - Synthetic `"<zip>/<entry>"` path for naming and logs.
 * @param content - The decompressed entry bytes (already size-gated).
 * @param filters - The resolved filter set.
 * @param maxFileSize - Size gate for any extracted embedded PPDB (`0` disables).
 */
function difFromCandidateBuffer(
  displayPath: string,
  content: Buffer<ArrayBuffer>,
  filters: DifFilters,
  maxFileSize: number,
): PreparedDif[] {
  if (content.length === 0) {
    return [];
  }
  const format = peekBufferFormat(content);
  if (format === "unknown") {
    return [];
  }
  const formatOk = formatMatches(format, filters.formats);
  const readForPpdb =
    format === "pe" && formatMatches("portablepdb", filters.formats);
  if (!(formatOk || readForPpdb)) {
    return [];
  }
  // A ZIP entry's oversized embedded PPDB stays advisory (not counted), matching
  // how oversized ZIP entries are handled elsewhere in this file.
  return difFromBuffer(displayPath, content, filters, maxFileSize).difs;
}

/**
 * Expand a `.zip` archive at `path` into prepared debug files.
 *
 * Returns `null` when `path` is not a ZIP (the caller then handles it as a
 * normal file) or when the container is skipped wholesale (too large / malformed
 * — see {@link readZipDifEntries}). Otherwise extracts each entry (bounded by
 * `maxFileSize` and `maxTotalSize`) and runs it through
 * {@link difFromCandidateBuffer}. Nested archives are not recursed.
 *
 * Oversized entries are not surfaced here: they warn per entry inside
 * {@link readZipDifEntries} and are deliberately excluded from the exit-driving
 * oversized count (their format is unknown pre-decompression).
 *
 * @param path - The candidate path (possibly a `.zip`).
 * @param filters - The resolved filter set.
 * @param maxFileSize - Per-entry size gate passed through to entry extraction.
 * @param maxTotalSize - Cumulative extraction budget / container size cap.
 * @returns The matched debug files (possibly empty), or `null` when not a ZIP.
 */
async function prepareZipDifs(
  path: string,
  filters: DifFilters,
  maxFileSize: number,
  maxTotalSize: number,
): Promise<PreparedDif[] | null> {
  const zip = await readZipDifEntries(path, { maxFileSize, maxTotalSize });
  if (!zip) {
    return null;
  }
  const prepared: PreparedDif[] = [];
  for (const entry of zip.entries) {
    prepared.push(
      ...difFromCandidateBuffer(
        entry.path,
        entry.content,
        filters,
        maxFileSize,
      ),
    );
  }
  // A map isn't a debug file on its own: keep it with its module, as on disk.
  const entries = new Map(zip.entries.map((e) => [e.path, e.content]));
  return prepared.map((dif) => {
    const map = dif.objects.some((o) => o.fileFormat === "wasm")
      ? entries.get(wasmSourceMapPath(dif.path))
      : undefined;
    return map ? { ...dif, wasmSourceMap: map } : dif;
  });
}
