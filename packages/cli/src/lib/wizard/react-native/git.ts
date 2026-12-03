/**
 * Check and update a React Native project's `.gitignore`.
 */

import { existsSync, promises } from "node:fs";
import { gitignoreHasEntry } from "../utils/git.js";
import { debug } from "../utils/debug.js";

const GITIGNORE_FILENAME = ".gitignore";

/** What {@link addToGitignore} did. */
type GitignoreUpdate = "added" | "already-listed" | "failed";

/**
 * Appends `filepath` to the project's `.gitignore`, creating the file when
 * there is none, unless a line already lists it, so a second run doesn't
 * add it again.
 */
export async function addToGitignore(
  filepath: string,
): Promise<GitignoreUpdate> {
  try {
    const content = existsSync(GITIGNORE_FILENAME)
      ? await promises.readFile(GITIGNORE_FILENAME, "utf8")
      : "";
    if (gitignoreHasEntry(content, filepath)) {
      return "already-listed";
    }
    await promises.appendFile(GITIGNORE_FILENAME, `\n${filepath}\n`);
    return "added";
  } catch (error) {
    // The caller tells the user to add the path to .gitignore themselves.
    debug(error);
    return "failed";
  }
}

/**
 * Checks if gitignore file contains ios and android folders
 * Processes line by line, ignoring comments and checking for exact patterns
 */
export const isFolderInGitignore = async (folder: string): Promise<boolean> => {
  try {
    const content = await promises.readFile(GITIGNORE_FILENAME, {
      encoding: "utf-8",
    });

    // Split by lines and normalize line endings
    const lines = content.replace(/\r\n/g, "\n").split("\n");

    return lines.some((line) => {
      const lineWithoutComment = (line.split("#")[0] ?? "").trim();

      if (!lineWithoutComment || !lineWithoutComment.includes(folder)) {
        return false;
      }

      const patterns = [
        folder, // Exact match: ios
        `${folder}/`, // Folder with trailing slash: ios/
        `${folder}/*`, // Folder with wildcard: ios/*
        `/${folder}`, // Folder with leading slash: /ios
        `/${folder}/`, // Folder with leading and trailing slash: /ios/
      ];

      return patterns.includes(lineWithoutComment);
    });
  } catch (error) {
    // No readable .gitignore means the folder is not ignored.
    debug(error);
    return false;
  }
};
