/**
 * WebAssembly source maps as debug information files.
 *
 * Sentry symbolicates wasm frames in the native pipeline, which reads debug
 * files, so a module's source map is uploaded as a debug file next to the
 * module rather than in a JavaScript artifact bundle. Both upload commands
 * (`debug-file upload` and `sourcemap upload`) pair a module with its map
 * through this module, so the pairing rule lives in one place.
 */

import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { DebugFileUpload } from "../api/debug-files.js";
import { handleFileError, isRegularFile } from "../fs-utils.js";
import { logger } from "../logger.js";
import type { PreparedDif } from "./scan.js";

const log = logger.withTag("dif.wasm-sourcemap");

/**
 * Path of the source map that belongs to a WebAssembly module.
 *
 * Emscripten (`-gsource-map`) and dart2wasm write the map as
 * `<module>.wasm.map`, next to the module.
 */
export function wasmSourceMapPath(modulePath: string): string {
  return `${modulePath}.map`;
}

/**
 * The uploads for a prepared debug file: the file itself, followed by its
 * source map when it is a WebAssembly module that has one.
 *
 * Both `debug-file upload` and `sourcemap upload` build their lists with
 * this, so a module is sent the same way by either command.
 *
 * @param file - A prepared debug file
 * @returns The file's upload, then its source map's, if any
 */
export async function debugFileUploads(
  file: PreparedDif,
): Promise<DebugFileUpload[]> {
  const upload: DebugFileUpload = {
    name: basename(file.path),
    debugId: file.debugId,
    ...(file.codeId ? { codeId: file.codeId } : {}),
    ...(file.shaderGroup ? { shaderGroup: file.shaderGroup } : {}),
    content: file.content,
  };
  const sourceMap = await readWasmSourceMap(file);
  return sourceMap ? [upload, sourceMap] : [upload];
}

/**
 * Read the source map next to a WebAssembly module, as a separate DIF
 * carrying the module's debug id.
 *
 * Sentry detects the format from the JSON content and pairs the map with the
 * module by debug id, so the map must carry the module's build id; the scanner
 * only prepares modules that have one. A module scanned from inside a `.zip`
 * brings the map from the same archive instead (see `PreparedDif.wasmSourceMap`).
 * An unreadable map is skipped with a warning so it never aborts the upload of
 * the module itself.
 *
 * Sentry trusts a `debugId` written in the map over the one sent with it, so
 * the uploaded copy always carries the module's id (see {@link withDebugId});
 * the file on disk is not changed.
 *
 * @param file - A prepared debug file; anything but a wasm module is ignored
 * @returns The map's upload, or `undefined` when there is none to send
 */
async function readWasmSourceMap(
  file: PreparedDif,
): Promise<DebugFileUpload | undefined> {
  if (!file.objects.some((object) => object.fileFormat === "wasm")) {
    return;
  }
  const mapPath = wasmSourceMapPath(file.path);
  if (file.wasmSourceMap) {
    return mapUpload(file, mapPath, file.wasmSourceMap);
  }
  // A module from a `.zip` has a path inside the archive file, so no map on disk.
  if (!(await isRegularFile(mapPath, "readWasmSourceMap.stat"))) {
    log.debug(`No WebAssembly source map at ${mapPath}`);
    return;
  }
  let content: Buffer<ArrayBuffer>;
  try {
    content = await readFile(mapPath);
  } catch (error) {
    handleFileError(error, { operation: "readWasmSourceMap", path: mapPath });
    // Warned, not only logged: without its map the module can't be symbolicated.
    log.warn(
      `Could not read WebAssembly source map ${mapPath}, skipping`,
      error,
    );
    return;
  }
  return mapUpload(file, mapPath, content);
}

/** The upload of a module's map, carrying the module's debug id. */
function mapUpload(
  file: PreparedDif,
  mapPath: string,
  content: Buffer<ArrayBuffer>,
): DebugFileUpload {
  return {
    name: basename(mapPath),
    debugId: file.debugId,
    content: file.debugId
      ? withDebugId(content, file.debugId, mapPath)
      : content,
  };
}

/**
 * Return the map with `debugId` (and `debug_id`, when present) set to the
 * module's id.
 *
 * Written unless the map already names the module's id, with or without
 * dashes (Emscripten writes it as plain hex; the server normalizes both). It
 * is also written when the map has no id: the server reads `debugId` before
 * `debug_id` and accepts ids this CLI wouldn't parse, and two identical maps
 * of differently stamped modules must not upload as one file. Content that
 * can't be read as a JSON object is uploaded as is.
 */
function withDebugId(
  content: Buffer<ArrayBuffer>,
  moduleDebugId: string,
  mapPath: string,
): Buffer<ArrayBuffer> {
  let map: unknown;
  try {
    map = JSON.parse(content.toString("utf-8"));
  } catch (err) {
    // Also covers maps too large for one string (ERR_STRING_TOO_LONG).
    log.warn(
      `Could not read ${mapPath} to set its debug id; uploading it unchanged`,
      err,
    );
    return content;
  }
  if (typeof map !== "object" || map === null || Array.isArray(map)) {
    return content;
  }
  const json = map as Record<string, unknown>;
  const keys = "debug_id" in json ? ["debugId", "debug_id"] : ["debugId"];
  const compact = (id: unknown) =>
    typeof id === "string" ? id.toLowerCase().replaceAll("-", "") : id;
  if (keys.every((key) => compact(json[key]) === compact(moduleDebugId))) {
    return content;
  }
  const stale = keys
    .map((key) => json[key])
    .filter((id) => id !== undefined && compact(id) !== compact(moduleDebugId));
  if (stale.length > 0) {
    log.warn(
      `${mapPath} names debug id ${stale.join(", ")}, but its module's is ` +
        `${moduleDebugId}. Uploading the map with the module's id.`,
    );
  }
  for (const key of keys) {
    json[key] = moduleDebugId;
  }
  return Buffer.from(JSON.stringify(json));
}
