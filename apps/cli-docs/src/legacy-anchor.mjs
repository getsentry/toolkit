import { redirects } from "../redirects.mjs";

const PAGE = /^\/commands\/([\w-]+)\/?$/;
// Old to new anchor prefixes of renamed groups, such as "sentry-debug-files-" to
// "sentry-debug-file-". A redirect to a section is a moved command, not a rename.
const RENAMED = Object.entries(redirects)
  .filter(([, to]) => PAGE.test(to))
  .map((paths) => paths.map((path) => path.replace(PAGE, "sentry-$1-")));

/**
 * Finds the command section that an outdated anchor meant. Section ids used to
 * contain the arguments of the command, and still contain its group:
 * `sentry-debug-files-upload-path` is now `sentry-debug-file-upload`.
 *
 * @param {string} anchor
 * @param {string[]} ids the ids on the page
 * @returns {string | undefined} the id of the section
 */
export function currentAnchor(anchor, ids) {
  const renamed = RENAMED.find(([from]) => anchor.startsWith(from));
  const target = renamed ? anchor.replace(renamed[0], renamed[1]) : anchor;
  return ids
    .filter((id) => id.startsWith("sentry-") && `${target}-`.startsWith(`${id}-`))
    .sort((a, b) => b.length - a.length)[0];
}
