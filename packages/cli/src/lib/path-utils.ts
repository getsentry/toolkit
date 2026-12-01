/**
 * Path checks shared by commands that follow references found inside files
 * (sourcemap directives, WebAssembly `external_debug_info` pointers) or unpack
 * archives, and must not step outside a directory.
 */

import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Whether `path` is `root` itself or sits below it.
 *
 * Segment-aware, so `/dist-backup` is not inside `/dist` and a name such as
 * `..config` is not mistaken for a parent step. Both sides are resolved first.
 */
export function isPathInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/** Whether a reference is an `http(s)` URL rather than a local path. */
export function isRemoteUrl(reference: string): boolean {
  return reference.startsWith("http://") || reference.startsWith("https://");
}

/**
 * Resolve a reference found inside `fromFile` to a local path.
 *
 * Relative references are taken against the file's own directory, the way a
 * browser or debugger reads them. Remote URLs have no local file, so they
 * resolve to `null`.
 */
export function resolveLocalReference(
  fromFile: string,
  reference: string,
): string | null {
  return isRemoteUrl(reference) ? null : resolve(dirname(fromFile), reference);
}
