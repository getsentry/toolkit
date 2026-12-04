/**
 * The `.gitignore` check the wizards run before adding to it. Git commands
 * live in `src/lib/git.ts`.
 */

/**
 * Whether `.gitignore` content has a line that is exactly `entry`, ignoring
 * whitespace around it. The wizards check this before appending, so a second
 * run doesn't add the entry again.
 */
export function gitignoreHasEntry(content: string, entry: string): boolean {
  return content.split(/\r?\n/).some((line) => line.trim() === entry);
}
