import { redirects } from "../redirects.mjs";

const PAGE = /^\/commands\/([\w-]+)\/?$/;
// Old to new anchor prefixes of renamed groups, such as "sentry-debug-files-" to
// "sentry-debug-file-". A redirect to a section is a moved command, not a rename.
const RENAMED = Object.entries(redirects)
  .filter(([, to]) => PAGE.test(to))
  .map((paths) => paths.map((path) => path.replace(PAGE, "sentry-$1-")));

/**
 * Finds the command heading that an outdated anchor meant. Heading ids contain
 * the command's arguments, so they change when a group is renamed and when an
 * argument is added: `sentry-debug-files-upload-path` is now
 * `sentry-debug-file-upload-orgproject-path`.
 *
 * @param {string} anchor
 * @param {{ id: string, textContent: string | null }[]} headings
 * @returns {string | undefined} the id of the heading
 */
export function currentAnchor(anchor, headings) {
  const renamed = RENAMED.find(([from]) => anchor.startsWith(from));
  const target = `${renamed ? anchor.replace(renamed[0], renamed[1]) : anchor}-`;
  let match = { id: undefined, prefix: "" };
  for (const { id, textContent } of headings) {
    // "sentry debug-file upload [<org>/<project>] <path...>" without its arguments
    const command = (textContent ?? "").split(/ [<[]/)[0];
    const prefix = `${command.replaceAll(" ", "-")}-`;
    if (target.startsWith(prefix) && prefix.length > match.prefix.length) {
      match = { id, prefix };
    }
  }
  return match.id;
}
