/**
 * WebAssembly source maps as debug information files.
 *
 * Sentry symbolicates wasm frames in the native pipeline, which reads debug
 * files, so a module's source map is uploaded as a debug file next to the
 * module rather than in a JavaScript artifact bundle. Both upload commands
 * (`debug-files upload` and `sourcemap upload`) pair a module with its map
 * through this module, so the pairing rule lives in one place.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import type { DebugFileUpload } from "../api/debug-files.js";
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
 * Append a prepared debug file to the upload list, followed by its source map
 * when it is a WebAssembly module.
 *
 * Both `debug-files upload` and `sourcemap upload` build their lists with
 * this, so a module is sent the same way by either command.
 *
 * @param difs - Upload list to append to
 * @param file - A prepared debug file
 */
export function appendDebugFile(
  difs: DebugFileUpload[],
  file: PreparedDif,
): void {
  difs.push({
    name: basename(file.path),
    debugId: file.debugId,
    ...(file.codeId ? { codeId: file.codeId } : {}),
    ...(file.shaderGroup ? { shaderGroup: file.shaderGroup } : {}),
    content: file.content,
  });
  appendWasmSourceMap(difs, file);
}

/**
 * Append the source map next to a WebAssembly module as a separate DIF
 * carrying the module's debug id.
 *
 * Sentry detects the format from the JSON content and pairs the map with the
 * module by debug id, so the map must carry the module's build id; the scanner
 * only prepares modules that have one. A module scanned from inside a `.zip`
 * has no file next to it, so no map is found. An unreadable map is skipped
 * with a warning so it never aborts the upload of the module itself.
 *
 * Sentry trusts a `debugId` written in the map over the one sent with it, so
 * the uploaded copy always carries the module's id (see {@link withDebugId});
 * the file on disk is not changed.
 *
 * @param difs - Upload list to append to
 * @param file - A prepared debug file; anything but a wasm module is ignored
 */
function appendWasmSourceMap(difs: DebugFileUpload[], file: PreparedDif): void {
  if (!file.objects.some((object) => object.fileFormat === "wasm")) {
    return;
  }
  const mapPath = wasmSourceMapPath(file.path);
  if (!existsSync(mapPath)) {
    return;
  }
  let content: Buffer<ArrayBuffer>;
  try {
    content = readFileSync(mapPath);
  } catch (err) {
    log.warn(`Could not read WebAssembly source map ${mapPath}, skipping`, err);
    return;
  }
  difs.push({
    name: basename(mapPath),
    debugId: file.debugId,
    content: file.debugId
      ? withDebugId(content, file.debugId, mapPath)
      : content,
  });
}

/**
 * Return the map with `debugId` (and `debug_id`, when present) set to the
 * module's id.
 *
 * Always written, not only when the map names another id: the server reads
 * `debugId` before `debug_id` and accepts ids this CLI wouldn't parse, and two
 * identical maps of differently stamped modules must not upload as one file.
 * Content that can't be read as a JSON object is uploaded as is.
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
  if (keys.every((key) => json[key] === moduleDebugId)) {
    return content;
  }
  const compact = (id: unknown) =>
    typeof id === "string" ? id.toLowerCase().replaceAll("-", "") : id;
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
