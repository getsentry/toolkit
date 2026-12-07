/**
 * v4 renamed the `sentry-cli` command to `sentry`. Scripts written for v3
 * still call `sentry-cli`, and some get a v4 binary under that name: the
 * release registry's v3 download URL serves it. Instead of running v4 or
 * leaving them with "command not found", they get this message. It never
 * runs `sentry`: commands and flags changed since v3, so v4 cannot stand in
 * for v3.
 *
 * Three places show it: `bin.ts`, when this binary or the npm package runs as
 * `sentry-cli` (`@sentry/cli`'s `sentry-cli` bin, script/lib/npm-alias.ts, and
 * the Homebrew formula's `sentry-cli` symlink, `.craft.yml`), the `sentry-cli`
 * console script of the PyPI wheels (script/lib/python-wheel.ts), and the
 * `sentry-cli` that the `install` script writes next to `sentry`.
 */

import { basename } from "node:path";

export const SENTRY_CLI_RENAMED_MESSAGE = `Error: sentry-cli is now sentry. Sentry CLI v4 renamed the command and changed some commands and flags.
Update your scripts: https://cli.sentry.dev/migrating-from-v3/
Or stay on v3:
  npm:     npm install @sentry/cli@3
  pip:     pip install "sentry-cli<4"
  get-cli: curl -sL https://sentry.io/get-cli/ | SENTRY_CLI_VERSION=3 sh
`;

/** Not 127, which shells use for "command not found". */
export const SENTRY_CLI_RENAMED_EXIT_CODE = 1;

const SENTRY_CLI_NAME_RE = /^sentry-cli(\.exe)?$/i;

/**
 * Whether this process runs as `sentry-cli`. `argv0` is the name it was
 * invoked by, which keeps a symlink's name. `execPath` is the file itself,
 * which covers Windows, where `argv0` may lack the `.exe`. When the npm
 * package runs, both name Node, and `scriptPath` (`process.argv[1]`) is the
 * bin link that npm runs it through, such as `node_modules/.bin/sentry-cli`.
 * pnpm's bin scripts and npm's Windows `.cmd` shims pass the package file
 * instead, so there `sentry-cli` runs as `sentry`.
 */
export function runsAsSentryCli(
  argv0: string,
  execPath: string,
  scriptPath: string,
): boolean {
  return [argv0, execPath, scriptPath].some((path) =>
    SENTRY_CLI_NAME_RE.test(basename(path)),
  );
}
