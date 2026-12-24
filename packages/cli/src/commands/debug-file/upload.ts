/**
 * sentry debug-file upload [<org>/<project>] <path>...
 *
 * Scan files and directories for native debug information files (Mach-O/dSYM,
 * ELF, PE/PDB, Portable PDB, WASM, Breakpad, source bundles), filter them, and
 * upload them to Sentry via the DIF chunk-upload protocol.
 *
 * The target is an optional first argument (`upload-target.ts`); without it,
 * org/project are resolved via the standard cascade (env vars, DSN
 * auto-detection, config defaults). `--no-upload` (dry-run) resolves neither, so
 * it needs no credentials.
 *
 * Honors the server-advertised `max_file_size` (oversized files are skipped)
 * and `max_wait` (clamps the processing wait). `.zip` archives are scanned in
 * place (disable with `--no-zips`); `--derived-data` additionally scans Xcode's
 * DerivedData folder on macOS. Managed PE assemblies that embed a Portable PDB
 * have it extracted and uploaded automatically as a separate DIF, so does the
 * `<module>.wasm.map` source map next to a WebAssembly module, and
 * `--il2cpp-mapping` uploads Unity IL2CPP line mappings. BCSymbolMap
 * resolution (legacy `--symbol-maps`) is intentionally not supported: it only
 * applies to Apple Bitcode, which Apple has deprecated and the App Store no
 * longer accepts. Projects that still need it can use the legacy Rust
 * `sentry-cli`.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { SentryContext } from "../../context.js";
import { DebugFilesUploadOutputSchema } from "../../generated/output-schemas/debug-files.js";
import {
  type ChunkServerOptions,
  DEFAULT_MAX_DIF_SIZE,
  getChunkUploadOptions,
} from "../../lib/api/chunk-upload.js";
import {
  type DebugFileUpload,
  type DebugFileUploadResult,
  type DebugFilesUploadProgress,
  readDifContent,
  uploadDebugFiles,
} from "../../lib/api/debug-files.js";
import { buildCommand } from "../../lib/command.js";
import { reportCliError } from "../../lib/error-reporting.js";
import {
  createIl2cppLineMapping,
  createSourceBundle,
  createSourceBundleFromPaths,
  isParserTrap,
  type SourceBundleResult,
} from "../../lib/dif/index.js";
import { listPdbSourcePaths } from "../../lib/dif/probe.js";
import {
  buildDifFilters,
  debugIdMatches,
  type PreparedDif,
  prepareDifs,
  scanPaths,
  VALID_DIF_TYPES,
} from "../../lib/dif/scan.js";
import {
  createUploadProgressReporter,
  logFoundDebugFiles,
} from "../../lib/dif/upload-progress.js";
import { debugFileUploads } from "../../lib/dif/wasm-sourcemap.js";
import { choiceParser, parseText } from "../../lib/completion-target.js";
import { ContextError } from "../../lib/errors.js";
import { mapBounded } from "../../lib/fan-out.js";
import {
  colorTag,
  mdKvTable,
  renderMarkdown,
} from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { getAuthToken } from "../../lib/db/auth.js";
import { logger } from "../../lib/logger.js";
import { CONCURRENCY_LIMIT } from "../../lib/scan/constants.js";
import {
  type ResolvedTarget,
  resolveTargetSlugs,
} from "../../lib/resolve-target.js";
import { sentry } from "../../lib/app-identity.js";
import { parseSntrysClaim } from "../../lib/token-claims.js";
import {
  NO_WAIT_FLAG,
  resolveUploadWait,
  WAIT_FLAG,
} from "../../lib/upload-flags.js";
import {
  type UploadArguments,
  uploadArguments,
  uploadTargetDescription,
  uploadTargetNote,
} from "../../lib/upload-target.js";
import { isAllDigits } from "../../lib/utils.js";

const log = logger.withTag("debug-file.upload");

const usageHint = () => sentry`debug-file upload [<org>/<project>] <path>...`;

/** Relative path to Xcode's DerivedData folder under the user's home dir. */
const DERIVED_DATA_SUBPATH = "Library/Developer/Xcode/DerivedData";

/**
 * Resolve the effective scan paths, optionally appending Xcode's DerivedData
 * folder when `--derived-data` is set.
 *
 * DerivedData only exists on macOS; on other platforms the flag is a no-op
 * (with a warning). The folder is appended only when it actually exists, so the
 * stricter `scanPaths` existence check (which throws on a missing explicit
 * path) is never tripped by an absent DerivedData directory.
 *
 * @param paths - Positional paths supplied on the command line.
 * @param derivedData - Whether `--derived-data` was passed.
 * @returns The effective list of paths to scan.
 */
function collectScanPaths(
  paths: readonly string[],
  derivedData: boolean,
): string[] {
  if (!derivedData) {
    return [...paths];
  }
  if (process.platform !== "darwin") {
    log.warn("--derived-data is only supported on macOS; ignoring it.");
    return [...paths];
  }
  const derivedDataPath = join(homedir(), DERIVED_DATA_SUBPATH);
  if (!existsSync(derivedDataPath)) {
    log.warn(
      `Xcode DerivedData folder not found at ${derivedDataPath}; ignoring --derived-data.`,
    );
    return [...paths];
  }
  return [...paths, derivedDataPath];
}

// ── Types ───────────────────────────────────────────────────────────

/** Per-file entry in the command result. */
type UploadedFileSummary = {
  /** Name stamped on the DIF. */
  name: string;
  /** Advisory debug id, if known. */
  debugId?: string | undefined;
  /** Assembly state after upload (omitted for `--no-upload`). */
  state?: DebugFileUploadResult["state"];
  /** Server detail/error, if any. */
  detail?: string | null;
};

/** Structured result for the debug-file upload command. */
type DebugFilesUploadResult = {
  /** Organization slug. Omitted when `--no-upload` short-circuits. */
  org?: string;
  /** Project slug. Omitted when `--no-upload` short-circuits. */
  project?: string;
  /** Whether files were actually uploaded (false for `--no-upload`). */
  uploaded: boolean;
  /** Per-file results. */
  files: UploadedFileSummary[];
  /** Number of files uploaded (0 for `--no-upload`). */
  filesUploaded: number;
};

/** Flags accepted by the upload command. */
type UploadFlags = {
  type?: string[];
  id?: string[];
  "require-all"?: boolean;
  "no-debug"?: boolean;
  "no-unwind"?: boolean;
  "no-sources"?: boolean;
  "include-sources"?: boolean;
  "il2cpp-mapping"?: boolean;
  "derived-data"?: boolean;
  "no-zips"?: boolean;
  "no-upload"?: boolean;
  wait?: number | string;
  "no-wait"?: boolean;
  json?: boolean;
};

// ── Formatter ───────────────────────────────────────────────────────

/** Human-readable label for an empty-state cell. */
function noneCell(): string {
  return colorTag("muted", "none");
}

/** Format human-readable output for the upload result. */
function formatUploadResult(data: DebugFilesUploadResult): string {
  const rows: [string, string][] = [];
  if (data.org) {
    rows.push(["Organization", data.org]);
  }
  if (data.project) {
    rows.push(["Project", data.project]);
  }
  rows.push([
    data.uploaded ? "Files uploaded" : "Files found",
    String(data.files.length),
  ]);
  for (const file of data.files) {
    const id = file.debugId ?? noneCell();
    const suffix = file.state ? `  [${file.state}]` : "";
    rows.push(["DIF", `${id}  ${file.name}${suffix}`]);
  }
  return renderMarkdown(mdKvTable(rows));
}

// ── Helpers ─────────────────────────────────────────────────────────

/**
 * Swap the numeric org/project IDs that DSN or env resolution can yield for
 * their slugs, so the summary names the target the way users know it.
 *
 * Best effort: the lookup needs `project:read`, which CI org auth tokens
 * (`org:ci`) lack. On failure a numeric org falls back to the org slug
 * embedded in such a token (the only org it can upload to), and the IDs are
 * otherwise kept; both are valid API identifiers.
 */
async function withTargetSlugs(
  target: ResolvedTarget,
): Promise<ResolvedTarget> {
  try {
    return await resolveTargetSlugs(target);
  } catch (err) {
    log.debug(
      `Could not resolve slugs for ${target.org}/${target.project}`,
      err,
    );
    const tokenOrg = isAllDigits(target.org)
      ? parseSntrysClaim(getAuthToken())?.org
      : undefined;
    return tokenOrg
      ? { ...target, org: tokenOrg, orgDisplay: tokenOrg }
      : target;
  }
}

/** Build a stable dedupe key from a file's debug id and content hash. */
function difKey(dif: DebugFileUpload): string {
  const hash = Buffer.isBuffer(dif.content)
    ? createHash("sha1").update(dif.content).digest("hex")
    : dif.content.sha1;
  return `${dif.debugId ?? ""}:${hash}`;
}

/**
 * Read a source file from disk for source-bundle/IL2CPP resolution, returning
 * `null` (and logging at debug level) when it is not available locally.
 */
function readSourceFile(sourcePath: string): Uint8Array | null {
  try {
    return readFileSync(sourcePath);
  } catch (err) {
    log.debug(`Source file not available, skipping: ${sourcePath}`, err);
    return null;
  }
}

/**
 * Compute a Unity IL2CPP line mapping for a prepared file and, when non-empty,
 * append it as a separate `il2cpp` DIF carrying the file's debug id.
 *
 * The generated C++ source files the object references are read from disk;
 * files not present locally are skipped. A failure is warned about (see
 * {@link warnSkippedCompanion}) and never aborts the upload; a file with no
 * IL2CPP data is skipped silently.
 */
function appendIl2cppMapping(
  difs: DebugFileUpload[],
  file: PreparedDif,
  data: Uint8Array,
): void {
  let result: ReturnType<typeof createIl2cppLineMapping>;
  try {
    result = createIl2cppLineMapping(data, readSourceFile, file.debugId);
  } catch (err) {
    warnSkippedCompanion("IL2CPP line mapping", "il2cpp-mapping", file, err);
    return;
  }
  if (!result) {
    return;
  }
  difs.push({
    name: `${basename(file.path)}.il2cpp`,
    // Use the mapped object's own debug id so the DIF's id always matches its
    // contents (createIl2cppLineMapping maps the object with file.debugId).
    debugId: result.debugId,
    content: Buffer.from(result.mapping),
  });
}

/** Append a file's source bundle as a separate DIF, unless it has no files. */
function appendSourceBundle(
  difs: DebugFileUpload[],
  file: PreparedDif,
  result: SourceBundleResult,
): void {
  if (!result.bundle || result.fileCount === 0) {
    return;
  }
  // Stamp the bundle with the filter-passing primary object's debug id so it
  // matches the main DIF's advisory id, even when filters dropped the slice
  // `createSourceBundle` would otherwise have picked.
  const bundleDebugId = file.debugId ?? result.debugId ?? undefined;
  difs.push({
    name: `${bundleDebugId ?? basename(file.path)}.src.zip`,
    debugId: bundleDebugId,
    content: Buffer.from(result.bundle),
  });
}

/**
 * Build the source bundle of a PDB that is too large to parse, from the list
 * of source files it stores in one place. Unlike a full parse, this can't add
 * the C# sources that IL2CPP `source_info` markers reference.
 *
 * @returns The bundle, or `null` when `file` is not a PDB on disk or its list
 *   can't be read.
 */
async function bundleLargePdb(
  file: PreparedDif,
): Promise<SourceBundleResult | null> {
  const [object] = file.objects;
  if (Buffer.isBuffer(file.content) || object?.fileFormat !== "pdb") {
    return null;
  }
  try {
    const paths = await listPdbSourcePaths(file.content.path);
    return (
      paths &&
      createSourceBundleFromPaths(
        object,
        basename(file.path),
        paths,
        readSourceFile,
      )
    );
  } catch (err) {
    log.debug(`Could not bundle the sources of ${file.path} by path`, err);
    return null;
  }
}

/**
 * Warn that a file's source bundle or IL2CPP line mapping was not built, so
 * the file uploads without it.
 *
 * A `WebAssembly.RuntimeError` is a trap in the DIF parser, such as its 4 GiB
 * WASM heap running out on a very large file. That is our bug, not a bad
 * input, so it is also reported to Sentry.
 */
function warnSkippedCompanion(
  what: string,
  step: string,
  file: PreparedDif,
  err: unknown,
): void {
  log.warn(`Could not build the ${what} for ${file.path}, skipping it`, err);
  if (isParserTrap(err)) {
    reportCliError(err, { tags: { "dif.step": step } });
  }
}

/**
 * Convert prepared files into the DIF upload list.
 *
 * For each prepared file this queues the main DIF, then optionally a Unity
 * IL2CPP line-mapping DIF (`--il2cpp-mapping`) and a per-file source bundle
 * (`--include-sources`). Combining both also bundles the C# sources referenced
 * by IL2CPP `source_info` markers (`collectIl2cppSources`).
 *
 * Embedded Portable PDBs (extracted from managed PE assemblies during scanning)
 * arrive here as ordinary prepared DIFs, so no special handling is needed.
 *
 * Source files are read synchronously from the paths recorded in each object's
 * debug info; files not present locally are skipped. A bundle is only added
 * when it contains at least one source file.
 */
async function buildDifList(
  prepared: PreparedDif[],
  options: { includeSources: boolean; il2cppMapping: boolean },
): Promise<DebugFileUpload[]> {
  const { includeSources, il2cppMapping } = options;
  const uploads = await mapBounded(
    prepared,
    debugFileUploads,
    CONCURRENCY_LIMIT,
  );
  const difs: DebugFileUpload[] = [];
  for (const [index, file] of prepared.entries()) {
    difs.push(...(uploads[index] ?? []));

    if (!(il2cppMapping || includeSources)) {
      continue;
    }

    // The scan left whole files on disk; read this one back, so only one
    // file's bytes are in memory at a time.
    let data: Buffer<ArrayBuffer>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one file's bytes in memory at a time
      data = await readDifContent(file.content);
    } catch (err) {
      // Node can't read a file over 2 GiB whole.
      // oxlint-disable-next-line no-await-in-loop -- one bundle at a time
      const result = includeSources ? await bundleLargePdb(file) : null;
      if (result) {
        appendSourceBundle(difs, file, result);
      }
      const skipped = [
        ...(includeSources && !result ? ["source bundle"] : []),
        ...(il2cppMapping ? ["IL2CPP line mapping"] : []),
      ];
      if (skipped.length > 0) {
        log.warn(
          `Could not read ${file.path} again, skipping its ${skipped.join(" and ")}`,
          err,
        );
      }
      continue;
    }

    if (il2cppMapping) {
      appendIl2cppMapping(difs, file, data);
    }

    if (!includeSources) {
      continue;
    }

    let result: SourceBundleResult | null;
    try {
      result = createSourceBundle(data, basename(file.path), readSourceFile, {
        collectIl2cppSources: il2cppMapping,
      });
    } catch (err) {
      // A trap means the file didn't fit in the parser's memory.
      // oxlint-disable-next-line no-await-in-loop -- one bundle at a time
      result = isParserTrap(err) ? await bundleLargePdb(file) : null;
      if (!result) {
        warnSkippedCompanion("source bundle", "source-bundle", file, err);
        continue;
      }
    }
    appendSourceBundle(difs, file, result);
  }
  return difs;
}

/** Deduplicate DIFs by debug id + content hash, keeping the first occurrence. */
function dedupeDifs(difs: DebugFileUpload[]): DebugFileUpload[] {
  const seen = new Set<string>();
  const unique: DebugFileUpload[] = [];
  for (const dif of difs) {
    const key = difKey(dif);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(dif);
  }
  return unique;
}

/**
 * Determine which explicitly requested `--id` values were not found among the
 * uploaded files. Returns an empty array when `--id` was not used.
 */
function missingRequestedIds(
  requestedIds: string[] | undefined,
  prepared: PreparedDif[],
): string[] {
  if (!requestedIds || requestedIds.length === 0) {
    return [];
  }
  const foundIds = prepared.flatMap((p) => p.objects.map((o) => o.debugId));
  return requestedIds.filter(
    (requested) => !foundIds.some((found) => debugIdMatches(requested, found)),
  );
}

// ── Command ─────────────────────────────────────────────────────────

/**
 * Yield a no-upload (dry-run) result and return the appropriate hint.
 * Handles --require-all exit-code logic.
 */
function* doDryRun(
  setExitCode: (code: number) => void,
  params: {
    difs: DebugFileUpload[];
    missingIds: string[];
    requireAll: boolean;
    oversizedCount: number;
  },
) {
  const { difs, missingIds, requireAll, oversizedCount } = params;
  yield new CommandOutput({
    uploaded: false,
    files: difs.map((d) => ({ name: d.name, debugId: d.debugId })),
    filesUploaded: 0,
  });
  if (missingIds.length > 0 && requireAll) {
    setExitCode(1);
    return { hint: `Missing requested debug id(s): ${missingIds.join(", ")}` };
  }
  if (difs.length > 0) {
    return {
      hint: `Would upload ${difs.length} debug file(s). Remove --no-upload to upload.`,
    };
  }
  // Distinguish "nothing matched" from "files were skipped for size" so a
  // dry-run does not misleadingly report an empty scan. The count reflects
  // size-skipped files of a requested type; it does not claim that was the
  // only reason nothing would upload.
  return {
    hint:
      oversizedCount > 0
        ? `${oversizedCount} file(s) would be skipped for exceeding the maximum file size.`
        : `No debug information files found. Try: ${usageHint()}`,
  };
}

/**
 * Report that nothing was found to upload (no auth needed).
 * Exits 1 when requested ids are missing under `--require-all`, or when debug
 * files of a requested type were found but skipped for size or as invalid.
 */
function* doNothingToUpload(
  setExitCode: (code: number) => void,
  params: {
    missingIds: string[];
    requireAll: boolean;
    oversizedCount: number;
    invalidCount: number;
    maxFileSize: number;
  },
) {
  const { missingIds, requireAll, oversizedCount, invalidCount, maxFileSize } =
    params;
  yield new CommandOutput({
    uploaded: false,
    files: [],
    filesUploaded: 0,
  });
  // --require-all takes precedence: a requested id that wasn't found is the
  // most actionable failure, regardless of why the queue ended up empty.
  if (missingIds.length > 0 && requireAll) {
    setExitCode(1);
    return { hint: `Missing requested debug id(s): ${missingIds.join(", ")}` };
  }
  // Files of a requested type were found but skipped for size. Fail non-zero
  // with an accurate count (this does not claim it was the *only* reason the
  // queue is empty — other candidates may have failed id/feature filters).
  if (oversizedCount > 0) {
    setExitCode(1);
    return {
      hint: `No debug files were uploaded: ${oversizedCount} file(s) exceeded the maximum file size (${maxFileSize} bytes).`,
    };
  }
  // Files of a requested type were found but the parser rejected all of them
  // (each was logged as a warning). Exiting 0 here would let a build that
  // produced broken debug files pass without uploading anything.
  if (invalidCount > 0) {
    setExitCode(1);
    return {
      hint: `No debug files were uploaded: ${invalidCount} invalid debug file(s) were skipped.`,
    };
  }
  log.warn("No debug information files found.");
  return {
    hint: `No debug information files found. Try: ${usageHint()}`,
  };
}

/**
 * Perform the upload, yield the result, and return a hint. Non-terminal states
 * (error, not_found) set the exit code and return a descriptive hint. Files
 * skipped for exceeding the maximum file size — at scan time (`oversizedCount`)
 * or at upload time (returned as `error` results by `uploadDebugFiles`) — also
 * set a non-zero exit, so a partial size-drop is never reported as a clean
 * success (consistent with the all-dropped path in `doNothingToUpload`).
 * Also honors `--require-all` against the requested `--id` values.
 */
async function* doUpload(
  setExitCode: (code: number) => void,
  params: {
    org: string;
    project: string;
    difs: DebugFileUpload[];
    wait: boolean;
    maxWaitMs: number;
    missingRequestedIds: string[];
    requireAll: boolean;
    oversizedCount: number;
    maxFileSize: number;
    serverOptions?: ChunkServerOptions | undefined;
    onProgress?: ((event: DebugFilesUploadProgress) => void) | undefined;
  },
) {
  const results = await uploadDebugFiles(params);

  // Files the server (or the local size gate) rejected come back as
  // error/not_found results; they must not be counted as uploaded.
  const failures = results.filter(
    (r) => r.state === "error" || r.state === "not_found",
  );

  yield new CommandOutput({
    org: params.org,
    project: params.project,
    uploaded: true,
    files: results.map((r) => ({
      name: r.name,
      debugId: r.debugId,
      state: r.state,
      detail: r.detail,
    })),
    filesUploaded: results.length - failures.length,
  });

  // Scan-time oversized files were dropped before the queue was built, so they
  // never appear in `results`. Note them on any failure hint and treat them as
  // a failure in their own right below.
  const scanOversize =
    params.oversizedCount > 0
      ? ` ${params.oversizedCount} file(s) were skipped for exceeding the maximum file size (${params.maxFileSize} bytes).`
      : "";

  // Appended to whichever hint returns first so `--require-all` feedback is
  // never lost behind an upload failure or a size-drop (all already exit 1).
  const requireAllNote =
    params.requireAll && params.missingRequestedIds.length > 0
      ? ` Missing requested debug id(s): ${params.missingRequestedIds.join(", ")}.`
      : "";

  if (failures.length > 0) {
    setExitCode(1);
    const details = failures
      .map(
        (r) =>
          `${r.debugId ?? r.name}: ${r.state}${r.detail ? ` (${r.detail})` : ""}`,
      )
      .join("; ");
    return {
      hint: `${failures.length === 1 ? "1 file" : `${failures.length} files`} had failures: ${details}.${scanOversize}${requireAllNote}`,
    };
  }

  if (params.oversizedCount > 0) {
    setExitCode(1);
    return {
      hint: `Uploaded ${results.length} debug file(s) to ${params.org}/${params.project}, but ${params.oversizedCount} file(s) were skipped for exceeding the maximum file size (${params.maxFileSize} bytes).${requireAllNote}`,
    };
  }

  if (params.missingRequestedIds.length > 0 && params.requireAll) {
    setExitCode(1);
    return {
      hint: `Missing requested debug id(s): ${params.missingRequestedIds.join(", ")}`,
    };
  }

  return {
    hint: `Uploaded ${results.length} debug file(s) to ${params.org}/${params.project}`,
  };
}

export const uploadCommand = buildCommand({
  // Auth is not required for --no-upload (dry-run). The upload path resolves
  // the target, which triggers auth resolution.
  auth: false,
  docs: {
    brief: "Upload debug information files to Sentry",
    fullDescription:
      "Scan files and directories for native debug information files and " +
      "upload them to Sentry using the chunk-upload protocol. Supports " +
      "Mach-O/dSYM, ELF, PE/PDB, Portable PDB, WebAssembly, Breakpad, source " +
      "bundles, and DXIL shader binaries. Directories are scanned recursively.\n\n" +
      `${uploadTargetDescription()}\n\n` +
      "Filters:\n" +
      "  --type     Only upload files of the given type (repeatable):\n" +
      "             dsym, elf, pe, pdb, portablepdb, wasm, breakpad,\n" +
      "             sourcebundle, jvm, dxil\n" +
      "  --id       Only upload the object with the given debug id (repeatable)\n" +
      "  --no-debug / --no-unwind / --no-sources   Drop files whose only\n" +
      "             useful feature is the named one\n" +
      "  --derived-data   Also scan Xcode's DerivedData folder (macOS only)\n" +
      "  --no-zips        Do not scan inside .zip archives\n\n" +
      ".zip archives are scanned in place by default; nested archives are not " +
      "recursed.\n\n" +
      "In CI, the command waits up to five minutes for Sentry to finish " +
      "processing the upload and exits with an error if processing fails. " +
      "Elsewhere it exits once Sentry accepts the upload. Pass --wait or " +
      "--no-wait to override, and --wait=<seconds> to change the limit " +
      "(--wait=0 waits with no limit). The value must be attached with =.\n\n" +
      "Managed PE assemblies (.NET) that embed a Portable PDB have it extracted " +
      "and uploaded automatically as a separate <name>.pdb debug file.\n\n" +
      "A WebAssembly module's source map (<name>.wasm.map, next to the " +
      "module) is uploaded automatically with the module's debug id, so " +
      "Sentry can symbolicate it without DWARF. The module needs a build id; " +
      "add one with sentry debug-file wasm split.\n\n" +
      "With --il2cpp-mapping, Unity IL2CPP C++->C# line mappings are computed " +
      "from each file's referenced generated C++ sources and uploaded as " +
      "separate il2cpp debug files; combine with --include-sources to also " +
      "bundle the referenced C# source files.\n\n" +
      "BCSymbolMap resolution (legacy --symbol-maps) is not supported: it " +
      "only applies to Apple Bitcode, which Apple has deprecated. Use the " +
      "legacy Rust sentry-cli if you still need it.",
    examples: [
      {
        description:
          "Upload debug information files (scans directories recursively)",
        run: "debug-file upload ./build",
      },
      {
        description: "Upload to a given org and project",
        run: "debug-file upload my-org/my-project ./build",
      },
      {
        description: "Attach a source bundle to each file",
        run: "debug-file upload ./libexample.so --include-sources",
      },
      {
        description: "Scan a .zip archive in place",
        run: "debug-file upload ./symbols.zip",
      },
      {
        description: "Skip .zip archives",
        run: "debug-file upload ./build --no-zips",
      },
      {
        description: "Upload only dSYMs and wait for server-side processing",
        run: "debug-file upload ./dsyms --type dsym --wait",
      },
      {
        description: "Wait up to ten minutes for processing",
        run: "debug-file upload ./dsyms --wait=600",
      },
      {
        description: "Fail unless the requested debug ID is found",
        run: "debug-file upload ./build --id <debug-id> --require-all",
      },
      {
        description: "Unity: upload IL2CPP line mappings",
        run: "debug-file upload ./build --il2cpp-mapping",
      },
      {
        description:
          "Unity: upload IL2CPP line mappings with referenced C# sources",
        run: "debug-file upload ./build --il2cpp-mapping --include-sources",
      },
      {
        description: "Preview what would be uploaded (no credentials needed)",
        run: "debug-file upload ./build --no-upload",
      },
      {
        description: "Scan Xcode's DerivedData without uploading",
        run: "debug-file upload --derived-data --no-upload",
      },
    ],
  },
  output: {
    human: formatUploadResult,
    schema: DebugFilesUploadOutputSchema,
  },
  parameters: {
    positional: uploadArguments({
      brief: "[<org>/<project>] <file or directory>... to scan",
      usageHint,
    }),
    flags: {
      type: {
        kind: "parsed",
        parse: choiceParser(VALID_DIF_TYPES),
        brief:
          "Only upload files of this type (repeatable): dsym, elf, pe, pdb, " +
          "portablepdb, wasm, breakpad, sourcebundle, jvm, dxil",
        optional: true,
        variadic: true,
      },
      id: {
        kind: "parsed",
        parse: parseText,
        brief: "Only upload the object with this debug id (repeatable)",
        optional: true,
        variadic: true,
      },
      "require-all": {
        kind: "boolean",
        brief: "Fail if any --id value was not found among scanned files",
        optional: true,
        default: false,
      },
      "no-debug": {
        kind: "boolean",
        brief: "Do not upload files whose only feature is debug/symbol info",
        optional: true,
        default: false,
      },
      "no-unwind": {
        kind: "boolean",
        brief: "Do not upload files whose only feature is unwind info",
        optional: true,
        default: false,
      },
      "no-sources": {
        kind: "boolean",
        brief: "Do not upload files whose only feature is source info",
        optional: true,
        default: false,
      },
      "include-sources": {
        kind: "boolean",
        brief: "Build and upload a source bundle for each file with debug info",
        optional: true,
        default: false,
      },
      "il2cpp-mapping": {
        kind: "boolean",
        brief:
          "Compute and upload Unity IL2CPP line mappings for each scanned file",
        optional: true,
        default: false,
      },
      "derived-data": {
        kind: "boolean",
        brief: "Also scan Xcode's DerivedData folder (macOS only)",
        optional: true,
        default: false,
      },
      "no-zips": {
        kind: "boolean",
        brief: "Do not scan inside .zip archives",
        optional: true,
        default: false,
      },
      "no-upload": {
        kind: "boolean",
        brief: "Scan and print what would be uploaded without uploading",
        optional: true,
        default: false,
      },
      wait: WAIT_FLAG,
      "no-wait": NO_WAIT_FLAG,
    },
    aliases: {
      t: "type",
    },
  },
  async *func(this: SentryContext, flags: UploadFlags, args: UploadArguments) {
    const scanTargets = collectScanPaths(
      args.parsed.paths,
      Boolean(flags["derived-data"]),
    );
    if (scanTargets.length === 0) {
      throw new ContextError(
        "Debug file path(s)",
        usageHint(),
        [],
        uploadTargetNote(args.parsed),
      );
    }
    const { wait, maxWaitMs } = resolveUploadWait(flags, this.env);
    const requireAll = Boolean(flags["require-all"]);
    const setExitCode = (c: number) => {
      this.process.exitCode = c;
    };

    const filters = buildDifFilters({
      types: flags.type,
      ids: flags.id,
      noDebug: flags["no-debug"],
      noUnwind: flags["no-unwind"],
      noSources: flags["no-sources"],
    });

    // For a real upload, resolve org/project and fetch the server's upload
    // options up front. The server's advertised `maxFileSize` then gates the
    // scan, so a file the server would reject is never read into memory.
    // `--no-upload` stays auth-free and uses the generous default cap.
    let resolved: ResolvedTarget | null = null;
    let serverOptions: ChunkServerOptions | undefined;
    let maxFileSize = DEFAULT_MAX_DIF_SIZE;
    if (!flags["no-upload"]) {
      resolved = await withTargetSlugs(await args.resolved);
      serverOptions = await getChunkUploadOptions(resolved.org);
      if (serverOptions.maxFileSize && serverOptions.maxFileSize > 0) {
        maxFileSize = serverOptions.maxFileSize;
      }
    }

    const files = await scanPaths(scanTargets);
    const { prepared, oversizedCount, invalidCount } = await prepareDifs(
      files,
      filters,
      {
        maxFileSize,
        scanZips: !flags["no-zips"],
      },
    );
    const difs = dedupeDifs(
      await buildDifList(prepared, {
        includeSources: Boolean(flags["include-sources"]),
        il2cppMapping: Boolean(flags["il2cpp-mapping"]),
      }),
    );
    const missingIds = missingRequestedIds(flags.id, prepared);
    // Progress goes to stderr; JSON mode keeps stderr quiet for agents.
    const showProgress = !flags.json;
    if (showProgress && prepared.length > 0) {
      logFoundDebugFiles(prepared.length);
    }

    // Dry-run is purely informational: report what would upload (and surface
    // size skips) without erroring.
    if (flags["no-upload"]) {
      return yield* doDryRun(setExitCode, {
        difs,
        missingIds,
        requireAll,
        oversizedCount,
      });
    }

    if (difs.length === 0) {
      return yield* doNothingToUpload(setExitCode, {
        missingIds,
        requireAll,
        oversizedCount,
        invalidCount,
        maxFileSize,
      });
    }

    // `resolved` is guaranteed set here: the non-dry-run branch above resolved
    // it or threw.
    if (!resolved) {
      throw new ContextError("Organization and project", usageHint());
    }

    const progress = showProgress ? createUploadProgressReporter() : undefined;
    try {
      return yield* doUpload(setExitCode, {
        org: resolved.org,
        project: resolved.project,
        serverOptions,
        difs,
        wait,
        maxWaitMs,
        missingRequestedIds: missingIds,
        requireAll,
        oversizedCount,
        maxFileSize,
        onProgress: progress?.onProgress,
      });
    } finally {
      // A failed upload can leave a spinner on screen.
      progress?.stop();
    }
  },
});
