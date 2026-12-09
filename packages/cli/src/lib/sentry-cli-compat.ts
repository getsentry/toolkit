/**
 * v4 renamed the `sentry-cli` command to `sentry`. Scripts written for v3
 * still call `sentry-cli`, and some get a v4 binary under that name. Run as
 * `sentry-cli`, it runs as `sentry`, with {@link SENTRY_CLI_WARNING} on
 * stderr. v3 syntax runs as its v4 equivalent where there is one
 * (`runWithV4Equivalent`, lib/application.ts), as it does for `sentry`.
 *
 * It runs as `sentry-cli` from `@sentry/cli`'s `sentry-cli` bin
 * (script/lib/npm-alias.ts), the Homebrew formula's `sentry-cli` symlink
 * (`.craft.yml`), a binary saved as `sentry-cli`, and the `sentry-cli` that
 * the `install` script writes next to `sentry`, which passes
 * {@link SENTRY_CLI_SHIM_ARG} first.
 *
 * To remove this, delete this module, its call in `bin.ts`, and its tests
 * (test/lib/sentry-cli-compat.test.ts, test/e2e/sentry-cli-compat.test.ts).
 */

import { basename } from "node:path";

export const SENTRY_CLI_WARNING =
  "Warning: sentry-cli is now sentry (Sentry CLI v4), which runs v3 syntax as its v4 equivalent where there is one; output and exit codes changed. Update your scripts: https://cli.sentry.dev/migrating-from-v3/\n";

/**
 * First argument from the `sentry-cli` script that the `install` script
 * writes: it runs `sentry`, so the name does not tell.
 */
export const SENTRY_CLI_SHIM_ARG = "__sentry-cli";

const SENTRY_CLI_NAME_RE = /^sentry-cli(\.exe)?$/i;

/**
 * Whether this process runs as `sentry-cli`. `argv0` is the name it was
 * invoked by, which keeps a symlink's name. `execPath` is the file itself,
 * which covers Windows, where `argv0` may lack the `.exe`. When the npm
 * package runs, both name Node, and `scriptPath` (`process.argv[1]`) is the
 * bin link that npm runs it through, such as `node_modules/.bin/sentry-cli`.
 * pnpm's bin scripts and npm's Windows `.cmd` shims pass the package file
 * instead, so there `sentry-cli` runs as `sentry` with no warning.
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
 * Remove {@link SENTRY_CLI_SHIM_ARG} from `proc.argv`, and print
 * {@link SENTRY_CLI_WARNING} when the process runs as `sentry-cli`.
 */
export function warnWhenRunAsSentryCli(proc: {
  readonly argv: string[];
  readonly argv0: string;
  readonly execPath: string;
  readonly stderr: { write(text: string): unknown };
}): void {
  const fromShim = proc.argv[2] === SENTRY_CLI_SHIM_ARG;
  if (fromShim) {
    proc.argv.splice(2, 1);
  }
  if (
    fromShim ||
    runsAsSentryCli(proc.argv0, proc.execPath, proc.argv[1] ?? "")
  ) {
    proc.stderr.write(SENTRY_CLI_WARNING);
  }
}
