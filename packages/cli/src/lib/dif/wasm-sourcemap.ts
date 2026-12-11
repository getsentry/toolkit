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
import { readSourcemapDebugId } from "../sourcemap/debug-id.js";
import { debugIdMatches, type PreparedDif } from "./scan.js";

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
 * a map that names another id (stale, or from before the module was stamped)
 * would be filed under that id. The uploaded copy then gets the module's id;
 * the file on disk is not changed.
 *
 * @param difs - Upload list to append to
 * @param file - A prepared debug file; anything but a wasm module is ignored
 */
export function appendWasmSourceMap(
  difs: DebugFileUpload[],
  file: PreparedDif,
): void {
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
      ? alignDebugId(content, file.debugId, mapPath)
      : content,
  });
}

/**
 * Return the map with `debugId` (and `debug_id`, when present) set to the
 * module's id, if the map names a different one; otherwise the map as is.
 */
function alignDebugId(
  content: Buffer<ArrayBuffer>,
  moduleDebugId: string,
  mapPath: string,
): Buffer<ArrayBuffer> {
  const text = content.toString("utf-8");
  // Most maps carry no id; skip parsing a large map for nothing.
  if (!(text.includes('"debugId"') || text.includes('"debug_id"'))) {
    return content;
  }
  let map: Record<string, unknown>;
  try {
    map = JSON.parse(text) as Record<string, unknown>;
  } catch (err) {
    log.debug(`${mapPath} is not valid JSON; uploading it unchanged`, err);
    return content;
  }
  const mapDebugId = readSourcemapDebugId(map);
  if (!mapDebugId || debugIdMatches(mapDebugId, moduleDebugId)) {
    return content;
  }
  log.warn(
    `${mapPath} names debug id ${mapDebugId}, but its module's is ` +
      `${moduleDebugId}. Uploading the map with the module's id.`,
  );
  map["debugId"] = moduleDebugId;
  if ("debug_id" in map) {
    map["debug_id"] = moduleDebugId;
  }
  return Buffer.from(JSON.stringify(map));
}
