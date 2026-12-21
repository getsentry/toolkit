/**
 * Paths of Modules in Custom esbuild Namespaces
 *
 * esbuild writes the path of a module in a plugin's own namespace verbatim
 * into chunk hashes and sourcemaps. An absolute path makes the output depend
 * on where the checkout is, so plugins name these modules by their path
 * relative to the build's working directory, with `/` separators.
 */

import { relative, resolve } from "node:path";
import type { BuildOptions } from "esbuild";

/** The directory esbuild resolves the build's relative paths from. */
export function buildWorkingDir(options: BuildOptions): string {
  return options.absWorkingDir ?? process.cwd();
}

/** The namespace path of the file at `path`, relative to `workingDir`. */
export function toModulePath(workingDir: string, path: string): string {
  return relative(workingDir, path).replaceAll("\\", "/");
}

/** The absolute path of the file that {@link toModulePath} named. */
export function fromModulePath(workingDir: string, modulePath: string): string {
  return resolve(workingDir, modulePath);
}
