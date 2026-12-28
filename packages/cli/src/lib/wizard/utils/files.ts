/**
 * File search by extension or exact name for the wizards: Xcode projects
 * and schemes, scheme-management plists, Gradle build files, and Flutter's
 * `main.dart`.
 */

import { type Dirent, existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { debug } from "./debug.js";

type FindFilesOptions = {
  /**
   * Search subdirectories and match files only (default). With `false`,
   * match the entries of `directory` itself, directories included, such as
   * `.xcodeproj` bundles.
   */
  recursive?: boolean;
};

/** Paths, joined with `directory`, whose name ends with one of `extensions`. */
export function findFilesWithExtension(
  directory: string,
  extensions: string | readonly string[],
  options?: FindFilesOptions,
): string[] {
  const suffixes = typeof extensions === "string" ? [extensions] : extensions;
  return findFiles(
    directory,
    (filePath) => suffixes.some((suffix) => filePath.endsWith(suffix)),
    options?.recursive ?? true,
  );
}

/** Paths, joined with `directory`, of files under it named `fileName`. */
export function findFilesWithName(
  directory: string,
  fileName: string,
): string[] {
  return findFiles(
    directory,
    (filePath) => path.basename(filePath) === fileName,
    true,
  );
}

function findFiles(
  directory: string,
  predicate: (filePath: string) => boolean,
  recursive: boolean,
): string[] {
  if (!existsSync(directory)) {
    return [];
  }

  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    debug("Could not read directory while finding files:", directory, error);
    return [];
  }

  return entries.flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (!recursive) {
      return predicate(entryPath) ? [entryPath] : [];
    }
    if (entry.isDirectory()) {
      return findFiles(entryPath, predicate, recursive);
    }
    return predicate(entryPath) ? [entryPath] : [];
  });
}
