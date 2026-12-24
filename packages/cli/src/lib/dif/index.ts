/**
 * Debug Information File (DIF) parser.
 *
 * Thin TypeScript API over the `@sentry/symbolic` WASM module. Parses object
 * files (Mach-O/dSYM, ELF, PE/PDB, Portable PDB, WASM, Breakpad, SourceBundle)
 * entirely in-process — no native binary and no dependency on the legacy Rust
 * `sentry-cli`.
 *
 * `@sentry/symbolic` is a build-time (dev) dependency: the JS glue is bundled
 * by esbuild, and the `.wasm` bytes are loaded lazily on first use. Builds
 * ship them Brotli-compressed (`.wasm.br`) and decompress them in memory:
 *   - SEA binary: embedded asset via `node:sea.getRawAsset()`
 *   - npm bundle: file written next to the bundle at build time
 *   - dev (from source): the raw `.wasm` of the installed `@sentry/symbolic`
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { brotliDecompressSync } from "node:zlib";
import {
  __wbg_reset_state,
  Archive,
  type DebugSession,
  type FileEntry,
  il2cppLineMapping,
  initSync,
  type ObjectFile,
  SourceBundleWriter,
} from "@sentry/symbolic";
import { toArrayBufferBytes } from "../bytes.js";
import { reportCliError } from "../error-reporting.js";
import { logger } from "../logger.js";
import { getSeaRawAsset } from "../sea-assets.js";

const log = logger.withTag("dif");
const _require = createRequire(import.meta.url);

/**
 * SEA asset key for the embedded WASM bytes. Must match the `--assets`
 * argument passed to fossilize in `script/build.ts`.
 */
const DIF_WASM_ASSET_KEY = "dist-build/symbolic_bg.wasm.br";

/**
 * Package subpath for the WASM file, resolved at runtime only in dev (where
 * `@sentry/symbolic` is installed). It is marked `external` in the esbuild
 * configs (build.ts/bundle.ts), so the bundler never resolves/inlines it.
 */
const SYMBOLIC_WASM_SUBPATH = "@sentry/symbolic/symbolic_bg.wasm";

/** Per-object metadata extracted from a debug information file. */
export type DifObjectInfo = {
  /** Debug identifier (UUID, possibly with an age/appendix suffix). */
  debugId: string;
  /** Code identifier (GNU build-id, PE timestamp+size, etc.), if present. */
  codeId: string | null;
  /** CPU architecture (canonical name, e.g. `x86_64`, `arm64`, `unknown`). */
  arch: string;
  /** Object file format (canonical name, e.g. `elf`, `macho`, `pdb`, `pe`, `breakpad`). */
  fileFormat: string;
  /** Object kind (canonical name, e.g. `exe`, `lib`, `dbg`, `src`). */
  kind: string;
  /** Whether the object contains a symbol table. */
  hasSymbols: boolean;
  /** Whether the object contains debug info (DWARF/CodeView/...). */
  hasDebugInfo: boolean;
  /** Whether the object contains stack-unwind info. */
  hasUnwindInfo: boolean;
  /** Whether the object contains (or embeds) source files. */
  hasSources: boolean;
};

/** Result of parsing a debug information file (archive of one or more objects). */
export type DifArchiveInfo = {
  /** Container format of the archive (canonical name). */
  fileFormat: string;
  /** Objects contained in the archive (e.g. fat Mach-O has one per arch slice). */
  objects: DifObjectInfo[];
};

let initialized = false;

/**
 * Load the WASM bytes for the current runtime mode.
 *
 * In a SEA binary the bytes come from the embedded asset (fatal on error — no
 * fallback exists). In the npm bundle they come from a sibling file written
 * at build time. Both are Brotli-compressed. In dev the raw `.wasm` is
 * resolved from the installed `@sentry/symbolic` package.
 */
function loadWasmBytes(): Uint8Array {
  const seaAsset = getSeaRawAsset(DIF_WASM_ASSET_KEY);
  if (seaAsset) {
    return brotliDecompressSync(seaAsset);
  }
  const sibling = new URL("./vendor/symbolic_bg.wasm.br", import.meta.url);
  if (existsSync(sibling)) {
    return brotliDecompressSync(readFileSync(sibling));
  }
  // dev: resolve from the installed @sentry/symbolic package.
  try {
    return readFileSync(_require.resolve(SYMBOLIC_WASM_SUBPATH));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Could not locate the DIF parser WASM (${SYMBOLIC_WASM_SUBPATH}). ` +
        `Expected it next to the bundle or via @sentry/symbolic: ${msg}`,
    );
  }
}

/** Instantiate the WASM module once, lazily. */
function ensureInitialized(): void {
  if (initialized) {
    return;
  }
  initSync({ module: loadWasmBytes() });
  initialized = true;
}

/**
 * Whether `err` is a trap in the DIF parser, such as an allocation that its
 * 4 GiB WASM heap cannot satisfy, rather than a parse error.
 */
export function isParserTrap(err: unknown): boolean {
  // Matched by name: @types/node 22 does not declare `WebAssembly`.
  return err instanceof Error && err.name === "RuntimeError";
}

/**
 * Run `fn` against the DIF parser, and replace the WASM instance if it traps.
 *
 * A trap can leave the instance in a broken state, such as a Rust value that
 * stays borrowed, so every later call would fail too and one oversized file
 * would fail the rest of the upload. The reset runs after `fn` has freed its
 * handles: wasm-bindgen's `free()` does not check which instance a handle
 * came from, so freeing one after the reset would corrupt the new instance.
 */
function withParser<T>(fn: () => T): T {
  ensureInitialized();
  try {
    return fn();
  } catch (err) {
    if (isParserTrap(err)) {
      log.debug("The DIF parser trapped, resetting it", err);
      __wbg_reset_state();
    }
    throw err;
  }
}

/**
 * Free WASM handles now instead of waiting for their finalizers.
 *
 * Every `ObjectFile` and `DebugSession` holds a reference to the full file
 * bytes copied into WASM memory, so freeing only the `Archive` does not
 * release them. Finalizers run only between event-loop tasks, and
 * `debug-file upload` builds source bundles in one synchronous loop, so
 * without this each file's bytes stay in the 4 GiB WASM heap until the
 * allocator aborts with `RuntimeError: unreachable`.
 *
 * A handle fails to free only when an earlier call trapped and left the
 * module unusable. The first failure is reported to Sentry, since the caller
 * may have swallowed the trap itself, and the rest are still freed. Each
 * `free()` unregisters its finalizer first, so none of them runs later
 * against a broken module and crashes the process.
 */
function freeHandles(handles: readonly { free(): void }[]): void {
  let reported = false;
  for (const handle of handles) {
    try {
      handle.free();
    } catch (err) {
      log.debug("Failed to free a DIF parser handle", err);
      if (!reported) {
        reported = true;
        reportCliError(err, { tags: { "dif.step": "free-handle" } });
      }
    }
  }
}

/**
 * Parse a debug information file from an in-memory buffer.
 *
 * @param data - The full contents of the object file.
 * @returns Archive metadata including each contained object's debug id,
 *   code id, architecture, kind, and feature flags.
 * @throws If the buffer cannot be parsed as a known object format.
 */
export function parseDebugFile(data: Uint8Array): DifArchiveInfo {
  return withParser(() => {
    // The mapped result holds only plain values, so the WASM handles can be
    // freed when this returns.
    const archive = new Archive(data);
    let objects: ObjectFile[] = [];
    try {
      objects = archive.objects();
      return {
        fileFormat: archive.fileFormat,
        objects: objects.map(toObjectInfo),
      };
    } finally {
      freeHandles([...objects, archive]);
    }
  });
}

/** Copy a WASM object handle's metadata into plain values. */
function toObjectInfo(o: ObjectFile): DifObjectInfo {
  return {
    debugId: o.debugId,
    codeId: o.codeId ?? null,
    arch: o.arch,
    fileFormat: o.fileFormat,
    kind: o.kind,
    hasSymbols: o.hasSymbols,
    hasDebugInfo: o.hasDebugInfo,
    hasUnwindInfo: o.hasUnwindInfo,
    hasSources: o.hasSources,
  };
}

/** One object of a debug information file, as a standalone file. */
export type DifObjectFile = {
  /** The object's metadata. */
  object: DifObjectInfo;
  /** The bytes of a file that holds only this object. */
  data: Uint8Array<ArrayBuffer>;
};

/**
 * Parse a debug information file into one standalone file per object.
 *
 * Sentry accepts one object per uploaded debug file, so an archive with more
 * than one object (e.g. a fat Mach-O with one slice per architecture) must be
 * uploaded as one file per object. Each object's bytes come from symbolic's
 * `ObjectFile.data()`, which for a fat Mach-O is the slice the object was
 * parsed from. A single-object file is returned as-is, without a copy.
 *
 * @param data - The full contents of the object file.
 * @returns One entry per object, in archive order.
 * @throws If the buffer cannot be parsed as a known object format.
 */
export function splitDebugFile(data: Uint8Array<ArrayBuffer>): DifObjectFile[] {
  return withParser(() => {
    const archive = new Archive(data);
    let objects: ObjectFile[] = [];
    try {
      objects = archive.objects();
      return objects.map((o) => ({
        object: toObjectInfo(o),
        data: objects.length === 1 ? data : toArrayBufferBytes(o.data()),
      }));
    } finally {
      freeHandles([...objects, archive]);
    }
  });
}

/**
 * Detect the object file format without a full parse.
 *
 * @param data - The (possibly partial) contents of the object file.
 * @returns The detected format name (canonical, e.g. `elf`, `macho`, `unknown`).
 */
export function peekFormat(data: Uint8Array): string {
  return withParser(() => Archive.peek(data) ?? "unknown");
}

/** An embedded Portable PDB extracted from a managed PE object. */
export type EmbeddedPpdbResult = {
  /** The decompressed, standalone Portable PDB bytes. */
  ppdb: Uint8Array;
  /** Debug id of the PE the Portable PDB was embedded in (its advisory id). */
  debugId: string;
};

/**
 * Extract a Portable PDB embedded inside a managed Windows PE (.NET assembly).
 *
 * Managed PE images can carry their Portable PDB debug companion inline (debug
 * directory entry type 17, deflate-compressed). This narrows each object in the
 * archive to a PE via `ObjectFile.asPe()` and, for the first PE that embeds a
 * Portable PDB, decompresses and returns those bytes together with that PE's
 * debug id. The returned bytes are themselves a standalone Portable PDB that can
 * be parsed and uploaded as a separate debug information file.
 *
 * Non-PE objects (and PEs without an embedded PPDB) are skipped, so this is safe
 * to call unconditionally on any object file. A decompression/extraction error
 * for an individual object is swallowed (logged at debug level) and treated as
 * "no embedded PPDB", mirroring legacy `sentry-cli`, where a failed extraction
 * never aborts the surrounding upload.
 *
 * @param data - The full contents of the object file (archive).
 * @returns The embedded Portable PDB bytes plus the PE's debug id, or `null`
 *   when no object in the archive embeds a Portable PDB.
 * @throws If the buffer cannot be parsed as a known object format.
 */
export function extractEmbeddedPpdb(
  data: Uint8Array,
): EmbeddedPpdbResult | null {
  return withParser(() => {
    const archive = new Archive(data);
    let objects: ObjectFile[] = [];
    try {
      objects = archive.objects();
      for (const object of objects) {
        const pe = object.asPe();
        if (!pe) {
          continue;
        }
        try {
          const ppdb = pe.embeddedPpdb();
          if (ppdb) {
            return { ppdb, debugId: object.debugId };
          }
        } catch (err) {
          if (isParserTrap(err)) {
            throw err;
          }
          log.debug(
            `Failed to extract embedded Portable PDB for ${object.debugId}`,
            err,
          );
        } finally {
          // A bare free() that throws after a trap would replace the trap
          // being rethrown, and withParser would not reset the parser.
          freeHandles([pe]);
        }
      }
      return null;
    } finally {
      freeHandles([...objects, archive]);
    }
  });
}

/**
 * Select the single object that source-bundling operates on: the first object
 * that carries debug info, falling back to the first object in the archive.
 *
 * Fat archives (e.g. universal Mach-O) contain one object per arch slice, but
 * {@link createSourceBundle} bundles only one slice. Both the bundler and the
 * `print-sources` preview share this rule so they stay consistent about which
 * slice is the canonical one.
 *
 * @param objects - Objects in the archive (in archive order).
 * @returns The selected object, or `undefined` if the archive has no objects.
 */
export function selectBundledObject<T extends { hasDebugInfo: boolean }>(
  objects: readonly T[],
): T | undefined {
  return objects.find((object) => object.hasDebugInfo) ?? objects[0];
}

/** Result of building a source bundle from a debug information file. */
export type SourceBundleResult = {
  /** The source bundle ZIP bytes, or `null` if the bundle would be empty. */
  bundle: Uint8Array | null;
  /** Debug id of the object the bundle was built for, or `null` if the file has no objects. */
  debugId: string | null;
  /** Number of source files included in the bundle. */
  fileCount: number;
  /** Total number of objects in the archive (a bundle is built for one of them). */
  objectCount: number;
};

/**
 * Build a source bundle (a ZIP archive) from the source files referenced by a
 * debug information file.
 *
 * The object's debug info is walked for referenced source paths; for each,
 * `readSource` is invoked to supply that file's contents. Return `null` from
 * `readSource` to skip a path that isn't available locally. The bundle is built
 * entirely in memory; nothing is read from disk by this function itself.
 *
 * The bundle is built for the single object chosen by {@link selectBundledObject}
 * (first object with debug info, falling back to the first object), which matches
 * the single-object debug files this is used for; fat archives with multiple
 * debug-info slices are not split here.
 *
 * @param data - The full contents of the debug information file.
 * @param objectName - Name stamped on the bundle (typically the input file name).
 * @param readSource - Supplies source content for a referenced path, or `null` to skip.
 *   Invoked synchronously, so it must read synchronously (e.g. `readFileSync`).
 * @param options - Optional behavior flags.
 * @param options.collectIl2cppSources - When `true`, also include the C# source
 *   files referenced by Unity IL2CPP `source_info` markers in the object's
 *   generated C++ (used together with `--il2cpp-mapping`).
 * @returns The bundle bytes (or `null` if empty), the object's debug id, and the
 *   number of files included.
 * @throws If the buffer cannot be parsed, or if `readSource` throws.
 */
export function createSourceBundle(
  data: Uint8Array,
  objectName: string,
  readSource: (path: string) => Uint8Array | null,
  options?: { collectIl2cppSources?: boolean },
): SourceBundleResult {
  return withParser(() => {
    const archive = new Archive(data);
    let objects: ObjectFile[] = [];
    try {
      objects = archive.objects();
      const objectCount = objects.length;
      const object = selectBundledObject(objects);
      if (!object) {
        return { bundle: null, debugId: null, fileCount: 0, objectCount };
      }

      let fileCount = 0;
      const writer = new SourceBundleWriter();
      // Must be set before the one-shot writeObject() consumes the writer.
      if (options?.collectIl2cppSources) {
        writer.collectIl2cppSources = true;
      }
      // The filter runs before each file; we include everything the object
      // references and let the provider decide availability (returning null skips).
      const filter = (_path: string): boolean => true;
      const provider = (path: string): Uint8Array | null => {
        const content = readSource(path);
        if (content !== null) {
          fileCount += 1;
        }
        return content;
      };

      const bundle =
        writer.writeObject(object, objectName, filter, provider) ?? null;
      return { bundle, debugId: object.debugId, fileCount, objectCount };
    } finally {
      freeHandles([...objects, archive]);
    }
  });
}

/**
 * Build a source bundle from a list of source paths, for a debug file too
 * large for {@link createSourceBundle} to parse.
 *
 * @param object - The object the bundle is for.
 * @param objectName - Name stamped on the bundle (typically the input file name).
 * @param paths - The source paths the object references, each once, as
 *   symbolic reports them (see `listPdbSourcePaths`).
 * @param readSource - Supplies source content for a path, or `null` to skip.
 */
export function createSourceBundleFromPaths(
  object: Pick<DifObjectInfo, "arch" | "debugId">,
  objectName: string,
  paths: Iterable<string>,
  readSource: (path: string) => Uint8Array | null,
): SourceBundleResult {
  return withParser(() => {
    const { debugId } = object;
    const writer = new SourceBundleWriter();
    let finishing = false;
    try {
      // The attributes `writeObject` sets.
      writer.setAttribute("arch", object.arch);
      writer.setAttribute("debug_id", debugId);
      writer.setAttribute("object_name", objectName);
      let fileCount = 0;
      for (const path of paths) {
        const content = readSource(path);
        if (content !== null && writer.addFile(path, content)) {
          fileCount += 1;
        }
      }
      if (fileCount === 0) {
        return { bundle: null, debugId, fileCount, objectCount: 1 };
      }
      // finish() consumes the writer, so it must not be freed after this.
      finishing = true;
      return { bundle: writer.finish(), debugId, fileCount, objectCount: 1 };
    } finally {
      if (!finishing) {
        freeHandles([writer]);
      }
    }
  });
}

/** Result of computing a Unity IL2CPP line mapping for a debug information file. */
export type Il2cppMappingResult = {
  /** The serialized IL2CPP C++→C# line-mapping JSON document bytes. */
  mapping: Uint8Array;
  /** Debug id of the object the mapping was computed for. */
  debugId: string;
};

/**
 * Compute a Unity IL2CPP C++→C# line mapping for a debug information file.
 *
 * Unity's IL2CPP transpiles C# to C++, embedding `//<source_info:File.cs:line>`
 * markers in the generated C++. This enumerates the C++ source files referenced
 * by the object's debug info; for each, `readSource` supplies that file's
 * contents (return `null` to skip a path not available locally). The markers are
 * parsed into a C++→C# mapping serialized as a JSON document — the format Sentry
 * consumes for IL2CPP symbolication — which can be uploaded as a separate DIF.
 *
 * The mapping is computed for the object identified by `targetDebugId` when
 * given (so the returned debug id always matches the object the mapping
 * describes), otherwise for the single object chosen by
 * {@link selectBundledObject}, matching {@link createSourceBundle}. Nothing is
 * read from disk by this function itself; `readSource` performs all I/O.
 *
 * @param data - The full contents of the debug information file.
 * @param readSource - Supplies C++ source content for a referenced path, or
 *   `null` to skip. Invoked synchronously (e.g. `readFileSync`).
 * @param targetDebugId - Debug id of the specific object to map (typically the
 *   filter-matched primary). When omitted or not found, falls back to
 *   {@link selectBundledObject}.
 * @returns The serialized mapping bytes plus the mapped object's debug id, or
 *   `null` when the archive has no objects or the object references no IL2CPP
 *   `source_info` markers (an empty mapping).
 * @throws If the buffer cannot be parsed, or if `readSource` throws.
 */
export function createIl2cppLineMapping(
  data: Uint8Array,
  readSource: (path: string) => Uint8Array | null,
  targetDebugId?: string,
): Il2cppMappingResult | null {
  return withParser(() => {
    const archive = new Archive(data);
    let objects: ObjectFile[] = [];
    try {
      objects = archive.objects();
      // Map the caller's targeted object so the mapping content always corresponds
      // to the debug id the DIF advertises; without this a fat archive plus `--id`
      // could stamp one slice's id onto another slice's line mappings.
      const object =
        (targetDebugId
          ? objects.find((candidate) => candidate.debugId === targetDebugId)
          : undefined) ?? selectBundledObject(objects);
      if (!object) {
        return null;
      }
      const mapping = il2cppLineMapping(
        object,
        (path: string) => readSource(path) ?? undefined,
      );
      if (!mapping) {
        return null;
      }
      return { mapping, debugId: object.debugId };
    } finally {
      freeHandles([...objects, archive]);
    }
  });
}

/** A source file referenced by an object, with any resolved descriptor metadata. */
export type DifSourceFile = {
  /** Absolute path recorded in the debug info. */
  path: string;
  /** Whether the path resolved to a descriptor (embedded contents or a source link). */
  resolved: boolean;
  /**
   * The descriptor's source-file type (e.g. `source`, `minified_source`,
   * `source_map`), or `null` when the path did not resolve to a descriptor.
   */
  type: string | null;
  /** Source link URL carried by the descriptor, if any. */
  url: string | null;
  /** Debug id associated with the source, if any. */
  debugId: string | null;
  /** Source map URL reference, if any. */
  sourceMappingUrl: string | null;
};

/** The source files referenced by a single object within a debug file. */
export type DifObjectSources = {
  /** The object's debug identifier. */
  debugId: string;
  /** The object file format (e.g. `elf`, `pdb`). */
  fileFormat: string;
  /**
   * Whether the object carries debug info. Mirrors the slice-selection used by
   * {@link createSourceBundle} so callers can preview exactly the object that
   * `bundle-sources` would bundle.
   */
  hasDebugInfo: boolean;
  /** Source files referenced by the object's debug info. */
  files: DifSourceFile[];
  /**
   * Error message if opening the object's debug session or enumerating its
   * source files failed, otherwise `null`. When set, `files` is empty because
   * enumeration aborted — this is distinct from an object that genuinely
   * references no sources (where this stays `null`).
   */
  enumerationError: string | null;
};

/** All objects and the source files they reference, for a debug file. */
export type DifSourcesInfo = {
  objects: DifObjectSources[];
};

/**
 * Enumerate the source files referenced by a debug information file.
 *
 * For each object, opens a debug session and lists every referenced source
 * path, resolving each to its descriptor (embedded contents or a source link)
 * when available. Nothing is read from the local filesystem here.
 *
 * @param data - The full contents of the debug information file.
 * @returns Per-object lists of referenced source files with descriptor metadata.
 * @throws If the buffer cannot be parsed.
 */
export function listSources(data: Uint8Array): DifSourcesInfo {
  return withParser(() => {
    const archive = new Archive(data);
    let objects: ObjectFile[] = [];
    try {
      objects = archive.objects();
      return { objects: objects.map(listObjectSources) };
    } finally {
      freeHandles([...objects, archive]);
    }
  });
}

/** List the source files one object references; see {@link listSources}. */
function listObjectSources(object: ObjectFile): DifObjectSources {
  const files: DifSourceFile[] = [];
  let enumerationError: string | null = null;
  let session: DebugSession | undefined;
  let entries: FileEntry[] = [];
  try {
    session = object.debugSession();
    entries = session.files();
    for (const file of entries) {
      const path = file.abs_path_str;
      const descriptor = session.sourceByPath(path);
      // Only cheap descriptor metadata is read here. Reading `contents`
      // would copy the full source text across the wasm/JS boundary — and
      // re-encode the Rust UTF-8 string to a JS UTF-16 string — for every
      // referenced file, which listing references never needs.
      files.push({
        path,
        resolved: descriptor !== undefined,
        type: descriptor?.type ?? null,
        url: descriptor?.url ?? null,
        debugId: descriptor?.debugId ?? null,
        sourceMappingUrl: descriptor?.sourceMappingUrl ?? null,
      });
      descriptor?.free();
    }
  } catch (err) {
    // After a trap no other slice can be read either, and withParser must see
    // it to reset the parser.
    if (isParserTrap(err)) {
      throw err;
    }
    // One slice failing to enumerate must not abort the whole listing, but
    // the failure is recorded so callers can distinguish it from an object
    // that simply references no sources. Discard any entries collected before
    // the error so `files` stays empty when enumeration aborted (per the
    // DifObjectSources contract) — a partial list paired with an error would
    // mislead consumers and be hidden by the human formatter.
    files.length = 0;
    enumerationError = err instanceof Error ? err.message : String(err);
    log.debug(`Failed to enumerate sources for ${object.debugId}`, err);
  } finally {
    freeHandles(session ? [...entries, session] : entries);
  }
  return {
    debugId: object.debugId,
    fileFormat: object.fileFormat,
    hasDebugInfo: object.hasDebugInfo,
    files,
    enumerationError,
  };
}
