/**
 * The Android wizard: adds the Sentry Android Gradle plugin, configures the
 * SDK in `AndroidManifest.xml`, patches the main activity with a test error,
 * and writes `sentry.properties` for the plugin's ProGuard mapping upload.
 * Ported from sentry-wizard's `src/android`.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { isRegularFile } from "../../fs-utils.js";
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
  SENTRY_PROPERTIES_FILE,
} from "../utils/clack/index.js";
import { offerProjectScopedMcpConfig } from "../utils/clack/mcp-config.js";
import { clack } from "../utils/clack/prompts.js";
import { findFilesWithExtension } from "../utils/files.js";
import { fixLineEndings } from "../utils/line-endings.js";
import {
  buildAuthTokenSettingsUrl,
  DUMMY_AUTH_TOKEN,
} from "../utils/project-data.js";
import type { WizardOptions } from "../utils/types.js";
import { findActivitySourceFile, patchMainActivity } from "./code-tools.js";
import {
  addGradlePlugin,
  getNamespace,
  sdkReadsDataCollection,
  selectAppFile,
} from "./gradle.js";
import {
  addManifestSnippet,
  getMainActivity,
  isSentryConfigured,
} from "./manifest.js";
import { type ManifestOptions } from "./templates.js";
import {
  formatSampleRate,
  getReplaySettingsMessage,
  type ReplaySampleRates,
} from "../utils/replay-sample-rates.js";

const GRADLE_PLUGIN_DOCS = "https://docs.sentry.io/platforms/android/#install";
/** Env var that gives the Gradle plugin an auth token where `sentry.properties` has none. */
const AUTH_TOKEN_ENV_VAR = "SENTRY_AUTH_TOKEN";
/** Env var that gives the Gradle plugin a self-hosted server URL where `sentry.properties` has none. */
const URL_ENV_VAR = "SENTRY_URL";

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

  const appDir = path.dirname(appFile);
  const manifestFile = path.join(appDir, "src", "main", "AndroidManifest.xml");

  // The manifest step leaves a manifest that already configures Sentry as
  // it is, so asking what to write there would ignore the answers.
  const sentryConfigured = isSentryConfigured(manifestFile);
  if (sentryConfigured) {
    clack.log.info(
      `${chalk.cyan("AndroidManifest.xml")} already configures the Sentry SDK, so the Tracing, Logs, Profiling and Session Replay options stay as they are.`,
    );
  }
  const features = sentryConfigured
    ? NO_FEATURES
    : await askFeatures(projectData.replaySampleRates);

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
      ...features,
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

  const propertiesUrl = selfHosted ? sentryUrl : undefined;
  await addSentryCliConfig(
    { authToken, url: propertiesUrl },
    proguardMappingCliSetupConfig,
  );

  // The Gradle plugin's Release upload tasks fail without a token (and, on
  // self-hosted, the server URL), and the file that holds them stays on this
  // machine.
  const placeholderToken = await hasPlaceholderToken(authToken);
  Sentry.setTag("auth-token-placeholder", placeholderToken);
  clack.log.warn(
    authTokenWarning(
      placeholderToken,
      buildAuthTokenSettingsUrl(selectedProject.organization.slug, sentryUrl),
      propertiesUrl,
    ),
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

${chalk.yellow(
  placeholderToken
    ? `Replace the placeholder auth token in ${SENTRY_PROPERTIES_FILE} before building Release, and set ${ciEnvVars(propertiesUrl)} for Release builds on other machines and in CI.`
    : `Release builds on other machines and in CI need ${ciEnvVars(propertiesUrl)}, since ${SENTRY_PROPERTIES_FILE} is gitignored.`,
)}

${chalk.cyan(
  `You can validate your setup by launching your application and checking Sentry issues page afterwards
${issuesPageLink}`,
)}

Check out the SDK documentation for further configuration:
https://docs.sentry.io/platforms/android/
  `);
}

/** The manifest options that the Tracing, Logs, Profiling and Session Replay questions set. */
type Features = Omit<ManifestOptions, "dsn" | "userInfoKey">;

/** Features of a manifest that already configures Sentry, which the wizard doesn't change. */
const NO_FEATURES: Features = {
  enableLogs: false,
  enableTracing: false,
  enableProfiling: false,
  enableReplay: false,
};

/** Ask which features to set up, or take the answers from flags. */
async function askFeatures(
  replaySampleRates: ReplaySampleRates,
): Promise<Features> {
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

  // Session Replay doesn't need tracing, so it's asked either way.
  const enableReplay = await askFlagQuestion("replay", {
    enabledHint: "See https://docs.sentry.io/platforms/android/session-replay/",
  });
  Sentry.setTag("enable-session-replay", enableReplay);

  if (enableReplay) {
    clack.log.info(
      getReplaySettingsMessage(
        replaySampleRates,
        `session-sample-rate: ${formatSampleRate(replaySampleRates.sessionSampleRate)}, on-error-sample-rate: ${formatSampleRate(replaySampleRates.onErrorSampleRate)}`,
      ),
    );
    clack.log.message(
      "By default, all text content and images will be masked for privacy. You can customize this later.",
    );
  }

  return {
    enableLogs,
    enableTracing,
    enableProfiling,
    enableReplay,
    replaySampleRates,
  };
}

/**
 * Whether `sentry.properties` ends up with the placeholder token. The file
 * keeps a token it already had, so that one counts, not this run's
 * `authToken`. When the file can't be read, `authToken` decides.
 */
async function hasPlaceholderToken(authToken: string): Promise<boolean> {
  const file = path.join(process.cwd(), SENTRY_PROPERTIES_FILE);
  if (!(await isRegularFile(file))) {
    return authToken === DUMMY_AUTH_TOKEN;
  }
  const contents = await readFile(file, "utf8");
  return contents
    .split(/\r?\n/)
    .includes(proguardMappingCliSetupConfig.tokenContent(DUMMY_AUTH_TOKEN));
}

/**
 * Env vars that Release builds need where `sentry.properties` is missing:
 * the auth token, plus the server URL when the file holds one (self-hosted).
 */
function ciEnvVars(serverUrl: string | undefined): string {
  return serverUrl
    ? `${AUTH_TOKEN_ENV_VAR} and ${URL_ENV_VAR}`
    : AUTH_TOKEN_ENV_VAR;
}

/**
 * Warning that Release builds fail at the Sentry upload tasks wherever
 * `sentry.properties` has no real auth token: on every other machine, since
 * the file is gitignored, and on this one too when it holds the placeholder.
 *
 * @param serverUrl - Self-hosted server URL written to the file, if any
 */
function authTokenWarning(
  placeholderToken: boolean,
  settingsUrl: string,
  serverUrl: string | undefined,
): string {
  const file = chalk.cyan(SENTRY_PROPERTIES_FILE);
  const envVar = chalk.cyan(AUTH_TOKEN_ENV_VAR);
  const url = chalk.cyan(settingsUrl);
  const setUrl = serverUrl
    ? `${chalk.cyan(URL_ENV_VAR)} to ${chalk.cyan(serverUrl)}`
    : undefined;
  if (placeholderToken) {
    return `${file} holds a placeholder auth token (${chalk.cyan(
      `"${DUMMY_AUTH_TOKEN}"`,
    )}), so Release builds on this machine fail at the Sentry upload too. Replace it with a token from:\n${url}\n${file} is also gitignored, so Release builds on other machines fail the same way until they have a token: in CI, set ${envVar}${setUrl ? ` and ${setUrl}` : ""}, and teammates can create their own ${file}.`;
  }
  return `${file} holds your auth token${serverUrl ? " and server URL" : ""} and is gitignored, so other machines, such as a teammate's clone or CI, don't have ${serverUrl ? "them" : "it"}. Release builds there fail at the Sentry upload until a token is available: in CI, set ${envVar} to a token from:\n${url}\n${setUrl ? `Also set ${setUrl}.\n` : ""}Teammates can create their own ${file}.`;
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
