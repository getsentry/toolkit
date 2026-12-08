/**
 * v4 renamed the `sentry-cli` command to `sentry`. Scripts written for v3
 * still call `sentry-cli`, and some get a v4 binary under that name: the
 * release registry's v3 download URL serves it. Instead of running v4 or
 * leaving them with "command not found", they get this message. Commands and
 * flags changed since v3, so v4 does not stand in for v3, except for the
 * upload commands in {@link runsForwardedV3Command}.
 *
 * Four places show it: `bin.ts`, when this binary or the npm package runs as
 * `sentry-cli` (`@sentry/cli`'s `sentry-cli` bin, script/lib/npm-alias.ts, and
 * the Homebrew formula's `sentry-cli` symlink, `.craft.yml`), or with
 * {@link SENTRY_CLI_SHIM_ARG} first, from the `sentry-cli` that the `install`
 * script writes next to `sentry`; and the `sentry-cli` console script of the
 * PyPI wheels (script/lib/python-wheel.ts), which only prints the message.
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

/**
 * First argument from the `sentry-cli` script that the `install` script
 * writes: it runs `sentry`, so `bin.ts` cannot tell from the name.
 */
export const SENTRY_CLI_SHIM_ARG = "__sentry-cli";

export const SENTRY_CLI_FORWARDED_WARNING =
  "Warning: sentry-cli is now sentry. Running this command as sentry; a future release will stop running it as sentry-cli. Update your scripts: https://cli.sentry.dev/migrating-from-v3/\n";

/**
 * v3 upload commands that still run as `sentry-cli`. Build steps run them
 * and turn a failure into a warning, such as the Xcode run script phase of
 * sentry-wizard 9.1 and earlier, so the rename message kept builds passing
 * with nothing uploaded. v4 takes them as they are, or runs their v4
 * equivalent with a warning (`runWithV4Equivalent`, lib/application.ts).
 */
const FORWARDED_COMMANDS: readonly (readonly [string, string])[] = [
  ["debug-files", "upload"],
  ["sourcemaps", "upload"],
];

/**
 * Flags that v3 took before the command, and whether each takes a value: its
 * global flags, and the org and project of the upload commands.
 */
const V3_GLOBAL_FLAGS: ReadonlyMap<string, boolean> = new Map([
  ["--auth-token", true],
  ["--url", true],
  ["--header", true],
  ["--log-level", true],
  ["--org", true],
  ["-o", true],
  ["--project", true],
  ["-p", true],
  ["--quiet", false],
  ["--silent", false],
  ["--allow-failure", false],
]);

/**
 * Whether `sentry-cli` runs `args` as `sentry`: a command in
 * {@link FORWARDED_COMMANDS}, after any v3 global flags.
 *
 * @param args - The arguments after the program name
 */
export function runsForwardedV3Command(args: readonly string[]): boolean {
  let i = 0;
  for (let word = args[i]; word?.startsWith("-"); word = args[i]) {
    const eq = word.indexOf("=");
    const name = eq === -1 ? word : word.slice(0, eq);
    const takesValue = V3_GLOBAL_FLAGS.get(name);
    if (takesValue === undefined || (!takesValue && eq !== -1)) {
      return false;
    }
    i += takesValue && eq === -1 ? 2 : 1;
  }
  const [command, sub] = args.slice(i);
  return FORWARDED_COMMANDS.some(([c, s]) => c === command && s === sub);
}
