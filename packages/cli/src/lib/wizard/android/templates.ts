/**
 * Code and config snippets the Android wizard writes.
 */

/**
 * The Sentry Android Gradle plugin version written when the release registry
 * can't be reached: the latest release when this was set. It must be 6.23.0
 * or later, the first that installs sentry-android 8.58.0, which reads the
 * `io.sentry.data-collection.*` keys the wizard writes for it.
 */
export const FALLBACK_PLUGIN_VERSION = "6.29.0";

export const pluginsBlock = (version: string) => `
plugins {
    id 'io.sentry.android.gradle' version '${version}'
}

`;

export const pluginsBlockKts = (version: string) => `
plugins {
    id("io.sentry.android.gradle") version "${version}"
}

`;

export const plugin = (version: string) => `
    id 'io.sentry.android.gradle' version '${version}'
`;

export const pluginKts = (version: string) => `
    id("io.sentry.android.gradle") version "${version}"
`;

/**
 * The manifest key that turns on collecting user info. sentry-android 8.58.0
 * and later read `io.sentry.data-collection.user-info`, which also turns on
 * the other data collection defaults. Older SDKs ignore it and read only
 * `io.sentry.send-default-pii`, which 8.59.0 deprecated.
 */
export type UserInfoKey =
  | "io.sentry.data-collection.user-info"
  | "io.sentry.send-default-pii";

/** What the manifest's Sentry options set up, as the wizard's questions answered. */
export type ManifestOptions = {
  dsn: string;
  /** The key that turns on user info, which the app's SDK version decides. */
  userInfoKey: UserInfoKey;
  enableLogs: boolean;
  enableTracing: boolean;
  /**
   * Profiling with the `trace` lifecycle runs only during traces, so it needs
   * tracing: without `enableTracing`, the profiling options are left out.
   */
  enableProfiling: boolean;
  enableReplay: boolean;
};

/** Session Replay sample rates, the same as the React Native and Flutter wizards set. */
export const replaySessionSampleRate = "0.1";
export const replayOnErrorSampleRate = "1.0";

const userInteractionTracingLines = [
  "<!-- enable automatic transactions for user interactions (clicks, swipes, scrolls) -->",
  '<meta-data android:name="io.sentry.traces.user-interaction.enable" android:value="true" />',
];

const attachmentLines = [
  "<!-- enable screenshot for crashes (could contain sensitive/PII data) -->",
  '<meta-data android:name="io.sentry.attach-screenshot" android:value="true" />',
  "<!-- enable view hierarchy for crashes -->",
  '<meta-data android:name="io.sentry.attach-view-hierarchy" android:value="true" />',
];

/**
 * WebView tracing, which Sentry Android Gradle plugin 6.29.0 turns on by
 * default for sentry-android 8.67.0 and later, propagates traces only to the
 * hosts listed here. The wizard can't know the app's hosts, so the option is
 * written commented out, which every SDK version ignores.
 */
const webViewTracingLines = [
  "<!-- to connect traces with web content in WebViews, list the hosts they load (comma-separated) -->",
  '<!-- <meta-data android:name="io.sentry.webview-tracing.allowed-hosts" android:value="example.com" /> -->',
];

const tracingLines = [
  "",
  "<!-- enable the performance API by setting a sample-rate, adjust in production env -->",
  '<meta-data android:name="io.sentry.traces.sample-rate" android:value="1.0" />',
  ...webViewTracingLines,
];

const profilingLines = [
  "<!-- Enables Profiling while sampled traces are active. -->",
  "<!-- Sampling is evaluated once per session. Reduce this value in production. -->",
  '<meta-data android:name="io.sentry.traces.profiling.session-sample-rate" android:value="1.0" />',
  '<meta-data android:name="io.sentry.traces.profiling.lifecycle" android:value="trace" />',
];

const replayLines = [
  "<!-- Session Replay: session-sample-rate is the share of all sessions recorded, on-error-sample-rate the share of sessions with an error. -->",
  "<!-- Text and images are masked by default. Adjust the sample rates in production. -->",
  `<meta-data android:name="io.sentry.session-replay.session-sample-rate" android:value="${replaySessionSampleRate}" />`,
  `<meta-data android:name="io.sentry.session-replay.on-error-sample-rate" android:value="${replayOnErrorSampleRate}" />`,
];

const logsLines = [
  "<!-- enable Sentry Logs -->",
  '<meta-data android:name="io.sentry.logs.enabled" android:value="true" />',
];

/**
 * The Sentry options for the end of `<application>`: an empty line, then one
 * line per option or comment, each indented by `indent` and ending in a
 * newline, so the snippet goes right before the line of `</application>`.
 *
 * @param indent the indentation of the other children of `<application>`
 */
export const manifest = (
  {
    dsn,
    userInfoKey,
    enableLogs,
    enableTracing,
    enableProfiling,
    enableReplay,
  }: ManifestOptions,
  indent: string,
) => {
  const lines = [
    "<!-- Required: set your sentry.io project identifier (DSN) -->",
    `<meta-data android:name="io.sentry.dsn" android:value="${dsn}" />`,
    "<!-- Collect user info, such as the user's IP address, as well as cookies (except a deny list), HTTP bodies and database query data. See https://docs.sentry.io/platforms/android/configuration/options/#dataCollection to change what's collected -->",
    `<meta-data android:name="${userInfoKey}" android:value="true" />`,
    "",
    ...(enableTracing ? userInteractionTracingLines : []),
    ...attachmentLines,
    ...(enableTracing ? tracingLines : []),
    ...(enableTracing && enableProfiling ? profilingLines : []),
    ...(enableReplay ? replayLines : []),
    ...(enableLogs ? logsLines : []),
  ];
  return `\n${lines.map((line) => (line ? `${indent}${line}\n` : "\n")).join("")}`;
};

export const sentryImport = `import io.sentry.Sentry;\n`;

export const sentryImportKt = `import io.sentry.Sentry\n`;

export const testErrorSnippet = `
    // Sends a test error once, in debuggable builds, after the first layout so its screenshot shows your UI.
    // Remove these lines after confirming that your Sentry integration is working.
    if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
        final android.view.View contentView = findViewById(android.R.id.content);
        contentView.getViewTreeObserver().addOnGlobalLayoutListener(
                new android.view.ViewTreeObserver.OnGlobalLayoutListener() {
                    @Override
                    public void onGlobalLayout() {
                        contentView.getViewTreeObserver().removeOnGlobalLayoutListener(this);
                        try {
                            throw new Exception("This app uses Sentry! :)");
                        } catch (Exception e) {
                            Sentry.captureException(e);
                        }
                    }
                });
    }
`;

export const testErrorSnippetKt = `
    // Sends a test error once, in debuggable builds, after the first layout so its screenshot shows your UI.
    // Remove these lines after confirming that your Sentry integration is working.
    if ((applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
        val contentView = findViewById<android.view.View>(android.R.id.content)
        contentView.viewTreeObserver.addOnGlobalLayoutListener(
            object : android.view.ViewTreeObserver.OnGlobalLayoutListener {
                override fun onGlobalLayout() {
                    contentView.viewTreeObserver.removeOnGlobalLayoutListener(this)
                    try {
                        throw Exception("This app uses Sentry! :)")
                    } catch (e: Exception) {
                        Sentry.captureException(e)
                    }
                }
            },
        )
    }
`;

export const sourceContext = (orgSlug: string, projectSlug: string) => `

sentry {
    org = "${orgSlug}"
    projectName = "${projectSlug}"

    // this will upload your source code to Sentry to show it as part of the stack traces
    // disable if you don't want to expose your sources
    includeSourceContext = true
}
`;

export const sourceContextKts = (orgSlug: string, projectSlug: string) => `

sentry {
    org.set("${orgSlug}")
    projectName.set("${projectSlug}")

    // this will upload your source code to Sentry to show it as part of the stack traces
    // disable if you don't want to expose your sources
    includeSourceContext.set(true)
}
`;
