/**
 * CLI entry point.
 *
 * Stream error handlers are registered here (not in cli.ts) because they're
 * CLI-specific — the library uses captured Writers that don't have real streams.
 * See `lib/stream-errors.ts`.
 */

// Must stay the first import: later imports can load node:sqlite.
import "./lib/suppress-sqlite-warning.js";
import { wrapCall } from "./lib/react-native/wrap-call.js";
import {
  runsAsSentryCli,
  runsForwardedV3Command,
  SENTRY_CLI_FORWARDED_WARNING,
  SENTRY_CLI_RENAMED_EXIT_CODE,
  SENTRY_CLI_RENAMED_MESSAGE,
  SENTRY_CLI_SHIM_ARG,
} from "./lib/sentry-cli-rename.js";
import { installStreamErrorHandlers } from "./lib/stream-errors.js";
import { SENTRY_CLI } from "./sentry-cli.js";

/**
 * `true` in the npm package and the standalone binary. Their main script
 * (`chunk-main.ts`) runs `__complete` from a bundle of its own,
 * `complete.cjs`, so the CLI's chunks need no second copy of the
 * completion engine.
 */
declare const SENTRY_CLI_SEPARATE_COMPLETION: boolean | undefined;

// React Native Xcode build wrapper: when the RN build script invokes us in
// place of NODE_BINARY/HERMES_CLI_PATH (see `react-native xcode`), forward to
// the real Node/Hermes tool instead of running the CLI. Must run before any
// command parsing.
if (process.env["__SENTRY_RN_WRAP_XCODE_CALL"] === "1") {
  // oxlint-disable-next-line sentry-cli/no-process-exit -- forward the wrapped Node/Hermes tool's exit status; the CLI never started.
  process.exit(wrapCall());
}

const fromSentryCliShim = process.argv[2] === SENTRY_CLI_SHIM_ARG;
if (fromSentryCliShim) {
  process.argv.splice(2, 1);
}
const asSentryCli =
  fromSentryCliShim ||
  runsAsSentryCli(process.argv0, process.execPath, process.argv[1] ?? "");

if (asSentryCli && !runsForwardedV3Command(process.argv.slice(2))) {
  // A v3 script that got this binary as `sentry-cli`: say it is `sentry` now
  // instead of running v4 commands it was not written for.
  process.stderr.write(SENTRY_CLI_RENAMED_MESSAGE);
  process.exitCode = SENTRY_CLI_RENAMED_EXIT_CODE;
} else if (
  process.argv[2] === "__complete" &&
  !(
    typeof SENTRY_CLI_SEPARATE_COMPLETION !== "undefined" &&
    SENTRY_CLI_SEPARATE_COMPLETION
  )
) {
  // Shell completion runs on every TAB press: load only the completion
  // engine, never the full CLI (`@sentry/node`, the command tree).
  import("./complete-bin.js").catch(() => {
    // Completions should never crash — silently return no results
    process.exitCode = 0;
  });
} else {
  if (asSentryCli) {
    // A v3 upload command, which a build step may run without failing the
    // build when it fails: run it as `sentry`.
    process.stderr.write(SENTRY_CLI_FORWARDED_WARNING);
  }
  installStreamErrorHandlers();
  // startCli handles its own errors — this is a safety net for truly unexpected rejections
  import("./cli.js")
    .then(({ startCli }) => startCli(SENTRY_CLI))
    .catch(() => {
      process.exitCode = 1;
    });
}
