/**
 * The Android wizard: adds the Sentry Android Gradle plugin, configures the
 * SDK in `AndroidManifest.xml`, patches the main activity with a test error,
 * and writes `sentry.properties` for the plugin's ProGuard mapping upload.
 * Ported from sentry-wizard's `src/android`.
 */

import path from "node:path";
import chalk from "chalk";
import { Sentry, traceStep, withTelemetry } from "../telemetry.js";
import { abortIfSpotlightNotSupported } from "../utils/abort-if-sportlight-not-supported.js";
import {
  type CliSetupConfig,
  abort,
  addSentryCliConfig,
  askFlagQuestion,
  confirmContinueIfNoOrDirtyGitRepo,
  getOrAskForProjectData,
  printWelcome,
  propertiesCliSetupConfig,
} from "../utils/clack/index.js";
import { offerProjectScopedMcpConfig } from "../utils/clack/mcp-config.js";
import { clack } from "../utils/clack/prompts.js";
import { findFilesWithExtension } from "../utils/files.js";
import { fixLineEndings } from "../utils/line-endings.js";
import type { WizardOptions } from "../utils/types.js";
import { findActivitySourceFile, patchMainActivity } from "./code-tools.js";
import {
  addGradlePlugin,
  getNamespace,
  sdkReadsDataCollection,
  selectAppFile,
} from "./gradle.js";
import { addManifestSnippet, getMainActivity } from "./manifest.js";

const GRADLE_PLUGIN_DOCS = "https://docs.sentry.io/platforms/android/#install";

const proguardMappingCliSetupConfig: CliSetupConfig = {
  ...propertiesCliSetupConfig,
  name: "proguard mappings",
};

/** Run the Android wizard in its telemetry span. */
export async function runAndroidWizard(options: WizardOptions): Promise<void> {
  return await withTelemetry(
    {
      enabled: options.telemetryEnabled,
      integration: "android",
      wizardOptions: options,
    },
    () => runAndroidWizardWithTelemetry(options),
  );
}

async function runAndroidWizardWithTelemetry(
  options: WizardOptions,
): Promise<void> {
  printWelcome({
    wizardName: "Sentry Android Wizard",
  });

  await confirmContinueIfNoOrDirtyGitRepo({
    ignoreGitChanges: options.ignoreGitChanges,
    cwd: undefined,
  });

  const projectDir = process.cwd();
  const buildGradleFiles = findFilesWithExtension(projectDir, [
    ".gradle",
    ".gradle.kts",
  ]).map((file) => path.relative(projectDir, file));

  if (buildGradleFiles.length === 0) {
    clack.log.error(
      "No Gradle project found. Please run this command from the root of your project.",
    );
    return await abort();
  }

  const appFile = await traceStep("Select App File", () =>
    selectAppFile(buildGradleFiles, projectDir),
  );

  const projectData = await getOrAskForProjectData(options, "android");

  if (projectData.spotlight) {
    return await abortIfSpotlightNotSupported("Android");
  }

  const { selectedProject, selfHosted, sentryUrl, authToken } = projectData;

  const enableTracing = await askFlagQuestion("tracing", {
    enabledHint: "recommended",
  });

  // Ask if user wants to enable Sentry Logs
  const enableLogs = await askFlagQuestion("logs", {
    enabledHint: "See https://docs.sentry.io/platforms/android/logs/",
  });

  if (enableLogs) {
    clack.log.info(
      "Logs will be enabled with default settings. You can send logs using the Sentry.logger() APIs or use one of the integrations: https://docs.sentry.io/platforms/android/logs/#integrations.",
    );
  }

  // The manifest's profiling uses the `trace` lifecycle, which profiles only
  // while a trace runs, so profiling does nothing without tracing.
  let enableProfiling = false;
  if (enableTracing) {
    enableProfiling = await askFlagQuestion("profiling", {
      enabledHint: "recommended",
    });
  } else {
    clack.log.info(
      "Profiling: no (it only runs during traces, so it needs Tracing)",
    );
  }
  Sentry.setTag("enable-tracing", enableTracing);
  Sentry.setTag("enable-profiling", enableProfiling);
  Sentry.setTag("enable-logs", enableLogs);

  // ======== STEP 1. Add Sentry Gradle Plugin to build.gradle(.kts) ============
  clack.log.step(
    `Adding ${chalk.bold("Sentry Gradle plugin")} to your app's ${chalk.cyan(
      "build.gradle",
    )} file.`,
  );
  const gradlePlugin = await traceStep("Add Gradle Plugin", () =>
    addGradlePlugin(
      appFile,
      selectedProject.organization.slug,
      selectedProject.slug,
    ),
  );
  Sentry.setTag("gradle-plugin-added", gradlePlugin.pluginAdded);
  Sentry.setTag("gradle-check", gradlePlugin.gradleCheck);
  if (!gradlePlugin.pluginAdded) {
    clack.log.error(
      `Could not add the ${chalk.bold("Sentry Gradle plugin")} to ${chalk.cyan(appFile)}, because the file can't be written. Set up the plugin by hand.\nPlease follow the instructions at ${GRADLE_PLUGIN_DOCS}`,
    );
    return await abort();
  }
  if (gradlePlugin.gradleCheck === "failed") {
    warnGradleCheckFailed(appFile, gradlePlugin.gradleOutput);
  }

  // ======== STEP 2. Configure Sentry SDK via AndroidManifest ============
  clack.log.step(
    `Configuring Sentry SDK via ${chalk.cyan("AndroidManifest.xml")}`,
  );
  const appDir = path.dirname(appFile);
  const manifestFile = path.join(appDir, "src", "main", "AndroidManifest.xml");

  const userInfoKey = (await sdkReadsDataCollection(
    appFile,
    projectDir,
    gradlePlugin.addedVersion,
  ))
    ? "io.sentry.data-collection.user-info"
    : "io.sentry.send-default-pii";
  const manifestUpdated = traceStep("Update Android Manifest", () =>
    addManifestSnippet(manifestFile, {
      dsn: selectedProject.keys[0].dsn.public,
      userInfoKey,
      enableLogs,
      enableTracing,
      enableProfiling,
    }),
  );
  if (!manifestUpdated) {
    clack.log.warn(
      "Could not configure the Sentry SDK. You'll have to do it manually.\nPlease follow the instructions at https://docs.sentry.io/platforms/android/#configure",
    );
  }
  Sentry.setTag("android-manifest-updated", manifestUpdated);

  // ======== STEP 3. Patch Main Activity with a test error snippet ============
  clack.log.step(
    `Patching ${chalk.bold("Main Activity")} with a test error snippet.`,
  );
  const mainActivity = traceStep("Find Main Activity", () =>
    getMainActivity(manifestFile),
  );
  let packageName = mainActivity.packageName;
  if (!packageName) {
    // if no package name in AndroidManifest, look into gradle script
    packageName = getNamespace(appFile);
  }
  const activityName = mainActivity.activityName;
  Sentry.setTag("has-activity-name", !!activityName);
  Sentry.setTag("has-package-name", !!packageName);
  if (!activityName || !packageName) {
    clack.log.error(
      "Could not find the Activity with intent action MAIN, or the app's package name. You'll have to finish the setup by hand.\nPlease follow the instructions at https://docs.sentry.io/platforms/android/#verify",
    );
    return await abort();
  }
  const packageNameStable = packageName;
  const activityFile = await traceStep("Find Main Activity Source File", () =>
    findActivitySourceFile(appDir, packageNameStable, activityName),
  );

  const activityPatched = traceStep("Patch Main Activity", () =>
    patchMainActivity(activityFile),
  );
  if (!activityPatched) {
    clack.log.warn(
      "Could not patch main activity. You'll have to manually verify the setup.\nPlease follow the instructions at https://docs.sentry.io/platforms/android/#verify",
    );
  }
  Sentry.setTag("main-activity-patched", activityPatched);

  // ======== STEP 4. Add sentry.properties for the Gradle plugin ============
  clack.log.step(
    `Adding the auth token for the ${chalk.bold(
      "Sentry Android Gradle plugin",
    )} to ${chalk.cyan("sentry.properties")}.`,
  );

  await addSentryCliConfig(
    { authToken, url: selfHosted ? sentryUrl : undefined },
    proguardMappingCliSetupConfig,
  );

  // Offer optional project-scoped MCP config for Sentry with org and project scope
  await offerProjectScopedMcpConfig(
    selectedProject.organization.slug,
    selectedProject.slug,
  );

  // Fix mixed line endings caused by inserting LF content into CRLF files (Windows)
  fixLineEndings();

  // ======== OUTRO ========
  const issuesPageLink = selfHosted
    ? `${sentryUrl}organizations/${selectedProject.organization.slug}/issues/?project=${selectedProject.id}`
    : `https://${selectedProject.organization.slug}.sentry.io/issues/?project=${selectedProject.id}`;

  const headline =
    gradlePlugin.gradleCheck === "failed"
      ? chalk.yellow(
          "Sentry Android SDK setup finished, but the Gradle build verification failed.\nBuild the project in Android Studio to confirm the setup works.",
        )
      : chalk.greenBright("Successfully installed the Sentry Android SDK!");

  clack.outro(`
${headline}

${chalk.cyan(
  `You can validate your setup by launching your application and checking Sentry issues page afterwards
${issuesPageLink}`,
)}

Check out the SDK documentation for further configuration:
https://docs.sentry.io/platforms/android/
  `);
}

/**
 * Warn that `./gradlew` failed after the plugin was added. The build often
 * fails for reasons outside the plugin, so name those and show Gradle's own
 * error instead of blaming Sentry.
 */
function warnGradleCheckFailed(appFile: string, gradleOutput: string): void {
  clack.log.warn(
    `The Gradle build failed after adding the ${chalk.bold("Sentry Gradle plugin")} to ${chalk.cyan(appFile)}. This may be your build environment rather than the Sentry plugin. Common causes:
  - The JDK in your shell (${chalk.cyan("JAVA_HOME")} or ${chalk.cyan("java")} on your PATH) differs from the one Android Studio uses. Android Gradle plugin 9 needs JDK 17 or later.
  - There's no network connection to download the plugin and its dependencies.
  - The project already failed to build before the wizard ran.
The wizard continues with the rest of the setup. Gradle's output ended with:

${chalk.dim(gradleOutput)}

If the error points at the Sentry plugin, set it up by hand: ${GRADLE_PLUGIN_DOCS}`,
  );
}
