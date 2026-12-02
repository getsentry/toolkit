/**
 * Code and config snippets the Android wizard writes.
 */

export const pluginsBlock = (version = "3.12.0") => `
plugins {
    id 'io.sentry.android.gradle' version '${version}'
}

`;

export const pluginsBlockKts = (version = "3.12.0") => `
plugins {
    id("io.sentry.android.gradle") version "${version}"
}

`;

export const plugin = (version = "3.12.0") => `
    id 'io.sentry.android.gradle' version '${version}'
`;

export const pluginKts = (version = "3.12.0") => `
    id("io.sentry.android.gradle") version "${version}"
`;

/** What the manifest's Sentry options set up, as the wizard's questions answered. */
export type ManifestOptions = {
  dsn: string;
  enableLogs: boolean;
  enableTracing: boolean;
  /**
   * Profiling with the `trace` lifecycle runs only during traces, so it needs
   * tracing: without `enableTracing`, the profiling options are left out.
   */
  enableProfiling: boolean;
};

const userInteractionTracingLines = `    <!-- enable automatic transactions for user interactions (clicks, swipes, scrolls) -->
    <meta-data android:name="io.sentry.traces.user-interaction.enable" android:value="true" />
`;

const tracingLines = `
    <!-- enable the performance API by setting a sample-rate, adjust in production env -->
    <meta-data android:name="io.sentry.traces.sample-rate" android:value="1.0" />
`;

const profilingLines = `    <!-- Enables Profiling while sampled traces are active. -->
    <!-- Sampling is evaluated once per session. Reduce this value in production. -->
    <meta-data android:name="io.sentry.traces.profiling.session-sample-rate" android:value="1.0" />
    <meta-data android:name="io.sentry.traces.profiling.lifecycle" android:value="trace" />
`;

const logsLines = `    <!-- enable Sentry Logs -->
    <meta-data android:name="io.sentry.logs.enabled" android:value="true" />`;

export const manifest = ({
  dsn,
  enableLogs,
  enableTracing,
  enableProfiling,
}: ManifestOptions) => `
    <!-- Required: set your sentry.io project identifier (DSN) -->
    <meta-data android:name="io.sentry.dsn" android:value="${dsn}" />
    <!-- Add data like request headers, user ip address and device name, see https://docs.sentry.io/platforms/android/data-management/data-collected/ for more info -->
    <meta-data android:name="io.sentry.send-default-pii" android:value="true" />

${enableTracing ? userInteractionTracingLines : ""}    <!-- enable screenshot for crashes (could contain sensitive/PII data) -->
    <meta-data android:name="io.sentry.attach-screenshot" android:value="true" />
    <!-- enable view hierarchy for crashes -->
    <meta-data android:name="io.sentry.attach-view-hierarchy" android:value="true" />
${enableTracing ? tracingLines : ""}${
  enableTracing && enableProfiling ? profilingLines : ""
}${enableLogs ? logsLines : ""}
`;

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
