/**
 * The names that sessions of the Local daemon get. A session is a project of
 * organization `@local`, so its name looks like a slug and works in
 * `@local/<session>`, a URL, and a `project:` search without quotes.
 */

import { basename } from "node:path";
import { textParser } from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import { slugify } from "../../lib/utils.js";

/** Dots and capitals too, which no slug has, but directory names do. */
export const SESSION_NAME_RE = /^\w[\w.-]*$/;

/**
 * Check the name of a new session.
 *
 * @throws {ValidationError} When it doesn't look like a slug
 */
export function validateSessionName(name: string): string {
  if (SESSION_NAME_RE.test(name)) {
    return name;
  }
  const slug = slugify(name);
  throw new ValidationError(
    `Invalid session name '${name}'. Use letters, numbers, hyphens, underscores, and dots, starting with a letter, number, or underscore${slug ? `, such as '${slug}'` : ""}.`,
    "session",
  );
}

/** Parser of the `--session` flag. */
export const parseSessionName = textParser(validateSessionName);

/** The name of a session that is created in `cwd` without one. */
export function defaultSessionName(cwd: string): string {
  const name = basename(cwd);
  return SESSION_NAME_RE.test(name) ? name : slugify(name) || "session";
}
