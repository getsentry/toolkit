import {
  DEFAULT_REPLAY_SAMPLE_RATES,
  formatSampleRate,
  getOnErrorOnlyComment,
  type ReplaySampleRates,
} from "../utils/replay-sample-rates.js";

/**
 * The Xcode build phase that uploads debug symbols with `sentry debug-files
 * upload`. Xcode doesn't use the user's shell `PATH`, so the script adds the
 * standalone installer's and Homebrew's directories before looking for
 * `sentry`. Without an installed `sentry`, it runs the CLI from npm with
 * `npx`, which downloads it on the first build.
 *
 * The upload passes no `--org` or `--project`: `sentry` reads them from
 * `SENTRY_ORG` and `SENTRY_PROJECT`, which the script exports because CI has
 * no `.sentryclirc` (it is gitignored). Upload failures are Xcode warnings,
 * never build failures.
 *
 * The script calls `debug-files`, the old name of `debug-file`, because the
 * installed `sentry` can be a release from before the rename, and every
 * release still routes the old name.
 */
export function getRunScriptTemplate(
  orgSlug: string,
  projectSlug: string,
  uploadSource: boolean,
): string {
  // oxlint-disable-next-line sentry-cli/no-hardcoded-sentry-command -- Xcode runs this script with the installed `sentry`, not the process running the wizard.
  return `# This script is responsible for uploading debug symbols and source context for Sentry.
# Xcode doesn't use your shell's PATH; add the Sentry CLI installer's and Homebrew's directories.
export PATH="$HOME/.local/bin:$HOME/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

export SENTRY_ORG=${orgSlug}
export SENTRY_PROJECT=${projectSlug}
# The check skips unrelated sentry binaries, such as the self-hosted Sentry server's.
if sentry debug-files --help >/dev/null 2>&1; then
  set -- sentry
elif command -v npx >/dev/null 2>&1; then
  # No installed Sentry CLI: run it from npm, downloaded on the first build.
  set -- npx --yes sentry
else
  echo "warning: Sentry CLI not installed. Install it with: curl https://cli.sentry.dev/install -fsS | bash (see https://cli.sentry.dev/getting-started/)"
  exit 0
fi
if ! ERROR=$("$@" debug-files upload ${
    uploadSource ? "--include-sources " : ""
  }"$DWARF_DSYM_FOLDER_PATH" 2>&1 >/dev/null); then
  echo "warning: sentry - $ERROR"
fi
`;
}

/**
 * Whether `shellScript` is a Sentry debug-file upload build phase: one that
 * runs `debug-files upload` or `debug-file upload` (the wizard's, which picks
 * `sentry` or `npx sentry` first), or an older one that runs `sentry-cli`.
 */
export function isSentryUploadScript(shellScript: string): boolean {
  return (
    shellScript.includes("sentry-cli") ||
    /\bdebug-files?\s+upload\b/.test(shellScript)
  );
}

/** The debug-symbol file the upload build phase reads. */
export const scriptInputFile =
  "${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${TARGET_NAME}";

/** `scriptInputFile` quoted, as the build phase stores it in the `.pbxproj`. */
export const scriptInputPath = `"${scriptInputFile}"`;

/** The Session Replay guide that the wizard's question and the snippet link. */
export const SESSION_REPLAY_DOCS_URL =
  "https://docs.sentry.io/platforms/apple/guides/ios/session-replay/";

/** What the SDK init snippet sets up, as the wizard's questions answered. */
export type SnippetOptions = {
  dsn: string;
  enableLogs: boolean;
  enableTracing: boolean;
  /** Profiling with the trace lifecycle runs only during traces, so it needs tracing. */
  enableProfiling: boolean;
  /** Session Replay records on its own, with or without tracing. */
  enableReplay: boolean;
  /** Session Replay sample rates for the org's plan. */
  replaySampleRates?: ReplaySampleRates | undefined;
};

/** The comment above the replay sample rates of the init snippets. */
function getReplayComment(
  { sessionSampleRate, onErrorSampleRate }: ReplaySampleRates,
  indent: string,
): string {
  if (sessionSampleRate === 0) {
    return getOnErrorOnlyComment(indent);
  }
  return `${indent}// Record Session Replays for ${Math.round(sessionSampleRate * 100)}% of sessions and ${Math.round(onErrorSampleRate * 100)}% of sessions with an error.`;
}

export function getSwiftSnippet({
  dsn,
  enableLogs,
  enableTracing,
  enableProfiling,
  enableReplay,
  replaySampleRates = DEFAULT_REPLAY_SAMPLE_RATES,
}: SnippetOptions): string {
  let snippet = `        SentrySDK.start { options in
            options.dsn = "${dsn}"

            // Adds IP for users.
            // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
            options.sendDefaultPii = true
`;

  if (enableTracing) {
    snippet += `
            // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
            // We recommend adjusting this value in production.
            options.tracesSampleRate = 1.0
`;
  }

  if (enableProfiling) {
    snippet += `
            #if !(os(watchOS) || os(tvOS) || os(visionOS))
            // Configure profiling. Visit https://docs.sentry.io/platforms/apple/profiling/ to learn more.
            options.configureProfiling = {
                $0.sessionSampleRate = 1.0 // We recommend adjusting this value in production.
                $0.lifecycle = .trace
            }
            #endif
`;
  }

  // sentry-cocoa 9.x defines `sessionReplay` only on iOS, tvOS, and, since
  // 9.28.0, visionOS. visionOS is left out on purpose: the wizard accepts any
  // 9.x, so a visionOS project resolved below 9.28.0 wouldn't compile it.
  if (enableReplay) {
    snippet += `
            #if os(iOS) || os(tvOS)
${getReplayComment(replaySampleRates, "            ")}
            // Visit ${SESSION_REPLAY_DOCS_URL} to learn more.
            options.sessionReplay.sessionSampleRate = ${formatSampleRate(replaySampleRates.sessionSampleRate)}
            options.sessionReplay.onErrorSampleRate = ${formatSampleRate(replaySampleRates.onErrorSampleRate)}
            #endif
`;
  }

  snippet += `
            // Uncomment the following lines to add more data to your events
            // options.attachScreenshot = true // This adds a screenshot to the error events
            // options.attachViewHierarchy = true // This adds the view hierarchy to the error events`;

  if (enableLogs) {
    snippet += `
            
            // Enable logs to be sent to Sentry
            options.enableLogs = true`;
  }

  snippet += `
        }
        #if DEBUG
        // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
        SentrySDK.capture(message: "This app uses Sentry! :)")
        #endif\n`;

  return snippet;
}

export function getObjcSnippet({
  dsn,
  enableLogs,
  enableTracing,
  enableProfiling,
  enableReplay,
  replaySampleRates = DEFAULT_REPLAY_SAMPLE_RATES,
}: SnippetOptions): string {
  let snippet = `    [SentrySDK startWithConfigureOptions:^(SentryOptions * options) {
        options.dsn = @"${dsn}";

        // Adds IP for users.
        // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
        options.sendDefaultPii = YES;
`;

  if (enableTracing) {
    snippet += `
        // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
        // We recommend adjusting this value in production.
        options.tracesSampleRate = @1.0;
`;
  }

  if (enableProfiling) {
    snippet += `
        #if !(TARGET_OS_WATCH || TARGET_OS_TV || TARGET_OS_VISION)
        // Configure profiling. Visit https://docs.sentry.io/platforms/apple/profiling/ to learn more.
        options.configureProfiling = ^(SentryProfileOptions *profiling) {
            profiling.sessionSampleRate = 1.0; // We recommend adjusting this value in production.
            profiling.lifecycle = SentryProfileLifecycleTrace;
        };
        #endif
`;
  }

  // sentry-cocoa's `sessionReplay` guard, minus visionOS (see the Swift
  // snippet) and minus `SENTRY_OBJC_HAS_UIKIT`: only the SentryObjC headers
  // define that macro, not the `@import Sentry` the snippet uses, so it would
  // compile Replay out.
  if (enableReplay) {
    snippet += `
        #if TARGET_OS_IOS || TARGET_OS_TV
${getReplayComment(replaySampleRates, "        ")}
        // Visit ${SESSION_REPLAY_DOCS_URL} to learn more.
        options.sessionReplay.sessionSampleRate = ${formatSampleRate(replaySampleRates.sessionSampleRate)};
        options.sessionReplay.onErrorSampleRate = ${formatSampleRate(replaySampleRates.onErrorSampleRate)};
        #endif
`;
  }

  snippet += `
        //Uncomment the following lines to add more data to your events
        //options.attachScreenshot = YES; //This will add a screenshot to the error events
        //options.attachViewHierarchy = YES; //This will add the view hierarchy to the error events`;

  if (enableLogs) {
    snippet += `
        
        // Enable logs to be sent to Sentry
        options.enableLogs = YES;`;
  }

  snippet += `
    }];
    #if DEBUG
    // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
    [SentrySDK captureMessage:@"This app uses Sentry!"];
    #endif\n`;

  return snippet;
}

export function getFastlaneSnippet(org: string, project: string): string {
  return `    sentry_debug_files_upload(
      org_slug: '${org}',
      project_slug: '${project}',
      include_sources: true
    )`;
}
