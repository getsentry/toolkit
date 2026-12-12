/**
 * WebAssembly modules and their source maps in the `sentry sourcemap`
 * commands.
 *
 * Emscripten (`-gsource-map`) and dart2wasm write `app.wasm` next to
 * `app.wasm.map`. Sentry symbolicates wasm frames in the native pipeline, so
 * the pair is uploaded as debug files, the same way `debug-files upload`
 * uploads it, and never goes into the JavaScript artifact bundle. That lets
 * `sourcemap upload` handle a build output that mixes JavaScript and wasm
 * without any wasm-specific flag.
 *
 * Sentry pairs a frame with its module by the module's `build_id` custom
 * section. A module without one is stamped with a random id, as
 * `debug-files wasm split` does: the section is appended after every other
 * section, so the code section and the map's offsets do not move. A module
 * that already has an id keeps it. As with the debug IDs injected into
 * JavaScript, the stamp only helps if it happens before the module is
 * deployed, which is why `sourcemap inject` stamps too.
 */

import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve as resolvePath } from "node:path";
import type ignore from "ignore";
import {
  type DebugFileUpload,
  type DebugFileUploadResult,
  uploadDebugFiles,
} from "../api/debug-files.js";
import { sentry } from "../app-identity.js";
import { buildDifFilters, prepareDifs } from "../dif/scan.js";
import {
  appendWasmSourceMap,
  wasmSourceMapPath,
} from "../dif/wasm-sourcemap.js";
import { mapBounded } from "../fan-out.js";
import { isRegularFile } from "../fs-utils.js";
import { logger } from "../logger.js";
import { CONCURRENCY_LIMIT } from "../scan/constants.js";
import { walkFiles } from "../scan/index.js";
import { WasmParseError } from "../wasm/binary.js";
import { splitWasm } from "../wasm/split.js";
import {
  type PathFilter,
  relativePosix,
  SOURCEMAP_SKIP_DIRS,
} from "./inject.js";

const log = logger.withTag("sourcemap.wasm");

/** A wasm module is always `.wasm`; `--ext` only selects JavaScript flavours. */
const WASM_EXTENSIONS: ReadonlySet<string> = new Set([".wasm"]);

/**
 * Which modules discovery considers. Mirrors the JavaScript discovery
 * settings, so `--ignore`, `--ignore-file`, and a glob target narrow wasm the
 * same way they narrow JavaScript.
 */
export type WasmDiscoveryOptions = {
  /** Gitignore-style matcher built from `--ignore` / `--ignore-file`. */
  ignoreMatcher?: ReturnType<typeof ignore> | undefined;
  /** Glob filter from a `sourcemap upload` target. */
  include?: PathFilter | undefined;
};

/** What happened to one module's `build_id`. */
export type WasmStampResult = {
  /** Absolute path to the `.wasm` module. */
  path: string;
  /** Whether the module got a `build_id` it lacked (in a dry run: would get). */
  stamped: boolean;
  /** Why the module was left alone, when it could not be read or written. */
  skipped?: string;
};

/** Outcome of uploading the wasm modules of one `sourcemap upload` run. */
export type WasmUploadResult = {
  /** Number of modules uploaded together with their source map. */
  modulesUploaded: number;
  /** Files the server rejected or could not find. */
  failures: DebugFileUploadResult[];
};

/**
 * Find the WebAssembly modules under `dir` that have a source map next to
 * them.
 *
 * A module without a map is left out: `sourcemap upload` handles source maps,
 * and `debug-files upload` uploads modules on their own. Uses the same walk as
 * JavaScript discovery (`node_modules` skipped, `.gitignore` ignored).
 *
 * @param dir - Directory to search
 * @param options - Ignore patterns and glob filter
 * @returns Absolute paths of the modules, in walk order
 */
export async function discoverWasmModules(
  dir: string,
  options: WasmDiscoveryOptions = {},
): Promise<string[]> {
  const { ignoreMatcher, include } = options;
  const absDir = resolvePath(dir);
  const candidates: string[] = [];
  for await (const entry of walkFiles({
    cwd: absDir,
    extensions: WASM_EXTENSIONS,
    alwaysSkipDirs: SOURCEMAP_SKIP_DIRS,
    hidden: include !== undefined,
    respectGitignore: false,
    maxFileSize: Number.POSITIVE_INFINITY,
  })) {
    const rel = relativePosix(absDir, entry.absolutePath);
    if (ignoreMatcher?.ignores(rel)) {
      continue;
    }
    if (include && !include(rel) && !include(wasmSourceMapPath(rel))) {
      continue;
    }
    candidates.push(entry.absolutePath);
  }
  const hasMap = await mapBounded(
    candidates,
    (path) => isRegularFile(wasmSourceMapPath(path), "discoverWasmModules"),
    CONCURRENCY_LIMIT,
  );
  return candidates.filter((_, index) => hasMap[index]);
}

/**
 * Give every module a `build_id`, writing the ones that lacked it.
 *
 * A module that already has an id is never rewritten, so a second run changes
 * nothing. A file that is not a valid module, or that can't be read or
 * written, is skipped with a warning; it is then not uploaded either, because
 * it has no id Sentry could match.
 *
 * @param paths - Module paths from {@link discoverWasmModules}
 * @param options - `dryRun` reports what would be stamped without writing
 * @returns One result per module, in input order
 */
export async function ensureWasmBuildIds(
  paths: readonly string[],
  options: { dryRun?: boolean | undefined } = {},
): Promise<WasmStampResult[]> {
  return await mapBounded(
    paths,
    (path) => ensureBuildId(path, options.dryRun ?? false),
    CONCURRENCY_LIMIT,
  );
}

/** Stamp one module; see {@link ensureWasmBuildIds}. */
async function ensureBuildId(
  path: string,
  dryRun: boolean,
): Promise<WasmStampResult> {
  try {
    const split = splitWasm(await readFile(path));
    if (split.moduleChanged && !dryRun) {
      await writeFile(path, split.module);
    }
    return { path, stamped: split.moduleChanged };
  } catch (error) {
    const reason = skipReason(error);
    if (!reason) {
      throw error;
    }
    log.warn(`Skipping WebAssembly module ${path}: ${reason}`);
    return { path, stamped: false, skipped: reason };
  }
}

/**
 * Why a module can't be stamped, for the errors that only affect that one
 * module. Anything else is unexpected and propagates.
 */
function skipReason(error: unknown): string | undefined {
  if (error instanceof WasmParseError) {
    return `not a valid WebAssembly module (${error.message})`;
  }
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof code === "string") {
    return `could not read or write it (${code})`;
  }
  return undefined;
}

/**
 * Build the debug-file upload list for the modules: each module, followed by
 * its source map carrying the module's debug id.
 *
 * Modules the scanner can't prepare, which in practice means modules without a
 * `build_id` (`--no-rewrite` skips stamping), are left out with a warning.
 *
 * @param paths - Module paths from {@link discoverWasmModules}
 * @returns The files to upload and the number of modules among them
 */
export async function prepareWasmUploads(
  paths: readonly string[],
): Promise<{ difs: DebugFileUpload[]; modules: number }> {
  const { prepared } = await prepareDifs(
    [...paths],
    buildDifFilters({ types: ["wasm"] }),
    { scanZips: false },
  );
  const preparedPaths = new Set(prepared.map((file) => file.path));
  for (const path of paths) {
    if (!preparedPaths.has(path)) {
      log.warn(
        `Skipping WebAssembly module ${path}: it has no build id. ` +
          `Add one with \`${sentry`debug-files wasm split`}\`, or upload without --no-rewrite.`,
      );
    }
  }
  const difs: DebugFileUpload[] = [];
  for (const file of prepared) {
    difs.push({
      name: basename(file.path),
      debugId: file.debugId,
      content: file.content,
    });
    appendWasmSourceMap(difs, file);
  }
  return { difs, modules: prepared.length };
}

/**
 * Upload WebAssembly modules and their source maps as debug files.
 *
 * Stamps missing build ids first unless `rewrite` is off, mirroring how
 * `sourcemap upload` injects debug IDs into JavaScript unless `--no-rewrite`
 * is set.
 *
 * @param params - Modules to upload, the target, and the wait settings
 * @returns How many modules were uploaded, and the files that failed
 */
export async function uploadWasmModules(params: {
  modules: readonly string[];
  org: string;
  project: string;
  rewrite: boolean;
  wait: boolean;
  maxWaitMs: number;
}): Promise<WasmUploadResult> {
  const { modules, org, project, rewrite, wait, maxWaitMs } = params;
  if (modules.length === 0) {
    return { modulesUploaded: 0, failures: [] };
  }
  let stampable = modules;
  if (rewrite) {
    const stamps = await ensureWasmBuildIds(modules);
    stampable = stamps.filter((s) => !s.skipped).map((s) => s.path);
  }
  const { difs, modules: prepared } = await prepareWasmUploads(stampable);
  if (difs.length === 0) {
    return { modulesUploaded: 0, failures: [] };
  }
  const results = await uploadDebugFiles({
    org,
    project,
    difs,
    wait,
    maxWaitMs,
  });
  const failures = results.filter(
    (r) => r.state === "error" || r.state === "not_found",
  );
  return { modulesUploaded: prepared, failures };
}
