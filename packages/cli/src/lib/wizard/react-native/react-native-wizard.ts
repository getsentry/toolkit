/**
 * The React Native wizard (`sentry wizard react-native`): installs
 * `@sentry/react-native`, initializes it, and sets up source map and debug
 * file uploads for Xcode, Gradle, Metro and Expo.
 */

import { buildProjectIssuesUrl } from "../../sentry-web-urls.js";
import { clack } from "../utils/clack/prompts.js";
import chalk from "chalk";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isRegularFile } from "../../fs-utils.js";

import { Sentry } from "../telemetry.js";
import { platform } from "node:os";
import {
  addModularHeaders,
  needsModularHeaders,
  podInstall,
  usesCocoaPod,
} from "./cocoapod.js";
import { traceStep, withTelemetry } from "../telemetry.js";
import { offerProjectScopedMcpConfig } from "../utils/clack/mcp-config.js";
import {
  type CliSetupConfigContent,
  abort,
  abortIfCancelled,
  addDotEnvSentryBuildPluginFile,
  addSentryCliConfig,
  askFlagQuestion,
  confirmContinueIfNoOrDirtyGitRepo,
  confirmContinueIfPackageVersionNotSupported,
  ensurePackageIsInstalled,
  getOrAskForProjectData,
  getPackageDotJson,
  installPackage,
  printWelcome,
  propertiesCliSetupConfig,
  runPrettierIfInstalled,
  SENTRY_DOT_ENV_FILE,
  SENTRY_PROPERTIES_FILE,
} from "../utils/clack/index.js";
import {
  getPackageVersion,
  hasPackageInstalled,
} from "../utils/package-json.js";
import {
  buildAuthTokenSettingsUrl,
  DUMMY_AUTH_TOKEN,
} from "../utils/project-data.js";
import { fulfillsVersionRange } from "../utils/semver.js";
import {
  isExpoCNG,
  patchExpoAppConfig,
  printSentryExpoMigrationOutro,
} from "./expo.js";
import { addExpoEnvLocal } from "./expo-env-file.js";
import { addSentryToExpoMetroConfig } from "./expo-metro.js";
import {
  addRNSentryGradlePlugin,
  doesAppBuildGradleIncludeRNSentryGradlePlugin,
  writeAppBuildGradle,
} from "./gradle.js";
import {
  addSentryInit,
  shouldSetUpReactNavigation,
  wrapRootComponent,
} from "./javascript.js";
import { patchMetroWithSentryConfig } from "./metro.js";
import { getReplaySettingsMessage } from "../utils/replay-sample-rates.js";
import { type ReactNativeWizardOptions } from "./options.js";
import {
  addDebugFilesUploadPhaseWithBundledScripts,
  addSentryWithBundledScriptsToBundleShellScript,
  findBundlePhase,
  findDebugFilesUploadPhase,
  getValidExistingBuildPhases,
  patchBundlePhase,
  usesSwiftPMAutolinking,
  writeXcodeProject,
} from "./xcode.js";

import xcode from "xcode";
import { DEFAULT_SKIP_DIRS, walkFiles } from "../../scan/index.js";
import { abortIfSpotlightNotSupported } from "../utils/abort-if-sportlight-not-supported.js";

/**
 * The first file under `dir` whose POSIX path relative to `dir` matches
 * `pattern`, skipping dotfiles, `node_modules`, build output, and CocoaPods'
 * `Pods`. Ignores `.gitignore`: Expo prebuild projects often ignore
 * `android/` and `ios/`.
 */
async function findProjectFile(
  dir: string,
  pattern: RegExp,
): Promise<string | undefined> {
  for await (const entry of walkFiles({
    cwd: path.resolve(dir),
    alwaysSkipDirs: [...DEFAULT_SKIP_DIRS, "Pods"],
    hidden: false,
    respectGitignore: false,
    maxFileSize: Number.POSITIVE_INFINITY,
    classifyBinary: false,
    concurrency: 1,
  })) {
    if (pattern.test(entry.relativePath)) {
      return path.join(dir, entry.relativePath);
    }
  }
  return undefined;
}

/** `ios/<name>.xcodeproj/project.pbxproj`, relative to the cwd. */
export function findXcodeProject(): Promise<string | undefined> {
  return findProjectFile("ios", /^[^/]+\.xcodeproj\/project\.pbxproj$/);
}

/** `app/build.gradle` in any folder, usually `android/`, relative to the cwd. */
export function findAppBuildGradle(): Promise<string | undefined> {
  return findProjectFile(".", /(^|\/)app\/build\.gradle$/);
}

export const RN_SDK_PACKAGE = "@sentry/react-native";
export const RN_SDK_SUPPORTED_RANGE = ">=6.12.0";
/**
 * First SDK version with `packages/core/Package.swift`
 * (getsentry/sentry-react-native#6784), which an iOS project with SwiftPM
 * autolinking needs to find Sentry.
 */
const RN_SDK_SWIFTPM_MIN_VERSION = "8.29.0";
/**
 * First SDK version whose iOS build scripts and `sentry.gradle` point
 * sentry-cli at `.env.sentry-build-plugin` in the React Native root
 * (getsentry/sentry-react-native#4281).
 */
const RN_SDK_DOTENV_MIN_VERSION = "6.3.0";

const IOS_SENTRY_PROPERTIES = `ios/${SENTRY_PROPERTIES_FILE}`;
const ANDROID_SENTRY_PROPERTIES = `android/${SENTRY_PROPERTIES_FILE}`;
const AUTH_TOKEN_ENV_VAR = "SENTRY_AUTH_TOKEN";

export const RN_PACKAGE = "react-native";
export const RN_HUMAN_NAME = "React Native";

export const SUPPORTED_RN_RANGE = ">=0.69.0";
export const SUPPORTED_EXPO_RANGE = ">=50.0.0";

/** The auth token, org, project and web URL the wizard writes to config files. */
export interface RNCliSetupConfigContent {
  authToken: string;
  org: string;
  project: string;
  url: string;
}

export async function runReactNativeWizard(
  params: ReactNativeWizardOptions,
): Promise<void> {
  return await withTelemetry(
    {
      enabled: params.telemetryEnabled,
      integration: "react-native",
      wizardOptions: params,
    },
    () => runReactNativeWizardWithTelemetry(params),
  );
}

export async function runReactNativeWizardWithTelemetry(
  options: ReactNativeWizardOptions,
): Promise<void> {
  const { telemetryEnabled, forceInstall } = options;

  printWelcome({
    wizardName: "Sentry React Native Wizard",
    telemetryEnabled,
  });

  if (options.spotlight) {
    return await abortIfSpotlightNotSupported("React Native");
  }

  await confirmContinueIfNoOrDirtyGitRepo({
    ignoreGitChanges: options.ignoreGitChanges,
    cwd: undefined,
  });

  const packageJson = await getPackageDotJson();
  const hasInstalled = (dep: string) => hasPackageInstalled(dep, packageJson);

  if (hasInstalled("sentry-expo")) {
    Sentry.setTag("has-sentry-expo-installed", true);
    printSentryExpoMigrationOutro();
    return;
  }

  await ensurePackageIsInstalled(packageJson, RN_PACKAGE, RN_HUMAN_NAME);

  const rnVersion = getPackageVersion(RN_PACKAGE, packageJson);
  if (rnVersion) {
    await confirmContinueIfPackageVersionNotSupported({
      packageName: RN_HUMAN_NAME,
      packageVersion: rnVersion,
      packageId: RN_PACKAGE,
      acceptableVersions: SUPPORTED_RN_RANGE,
      note: `Please upgrade to ${SUPPORTED_RN_RANGE} if you wish to use the Sentry Wizard.
Or setup using ${chalk.cyan(
        "https://docs.sentry.io/platforms/react-native/manual-setup/manual-setup/",
      )}`,
    });
  }

  // Before any file changes: the SDK range depends on how iOS links it.
  const xcodeProjectPath = await traceStep("detect-swiftpm", () =>
    findXcodeProject(),
  );
  const usesSwiftPM =
    !!xcodeProjectPath && usesSwiftPMAutolinking(xcodeProjectPath);

  await installPackage({
    packageName: RN_SDK_PACKAGE,
    alreadyInstalled: hasPackageInstalled(RN_SDK_PACKAGE, packageJson),
    forceInstall,
  });
  const sdkVersion = getPackageVersion(
    RN_SDK_PACKAGE,
    await getPackageDotJson(),
  );
  if (sdkVersion) {
    await confirmContinueIfPackageVersionNotSupported({
      packageName: "Sentry React Native SDK",
      packageVersion: sdkVersion,
      packageId: RN_SDK_PACKAGE,
      acceptableVersions: usesSwiftPM
        ? `>=${RN_SDK_SWIFTPM_MIN_VERSION}`
        : RN_SDK_SUPPORTED_RANGE,
      note: usesSwiftPM
        ? `The iOS project uses Swift Package Manager, which needs ${RN_SDK_PACKAGE} ${RN_SDK_SWIFTPM_MIN_VERSION} or later.\nOlder versions have no Package.swift, so the iOS build can't find Sentry.\nUpdate ${RN_SDK_PACKAGE} and run the wizard again.`
        : `Please upgrade to ${RN_SDK_SUPPORTED_RANGE} to continue with the wizard in this project.`,
    });
  } else {
    const continueWithoutSdk = await abortIfCancelled(
      clack.confirm({
        id: "continue-unsupported",
        message:
          "Could not detect Sentry React Native SDK version. Do you want to continue anyway?",
      }),
    );
    if (!continueWithoutSdk) {
      await abort(undefined, 0);
    }
  }
  Sentry.setTag(`detected-sentry-react-native-sdk-version`, sdkVersion);

  const expoVersion = getPackageVersion("expo", packageJson);
  const isExpo = !!expoVersion;
  if (expoVersion) {
    await confirmContinueIfPackageVersionNotSupported({
      packageName: "Expo SDK",
      packageVersion: expoVersion,
      packageId: "expo",
      acceptableVersions: SUPPORTED_EXPO_RANGE,
      note: `Please upgrade to ${SUPPORTED_EXPO_RANGE} to continue with the wizard in this Expo project.`,
    });
  }

  const projectData = await getOrAskForProjectData(options, "react-native");

  if (projectData.spotlight) {
    return await abortIfSpotlightNotSupported("React Native");
  }

  const { selectedProject, authToken, sentryUrl, selfHosted } = projectData;
  const orgSlug = selectedProject.organization.slug;
  const projectSlug = selectedProject.slug;
  const projectId = selectedProject.id;
  const cliConfig: RNCliSetupConfigContent = {
    authToken,
    org: orgSlug,
    project: projectSlug,
    url: sentryUrl,
  };

  // Ask if user wants to enable Tracing
  const enableTracing = await askFlagQuestion("tracing", {
    enabledHint: "recommended",
  });
  Sentry.setTag("enable-tracing", enableTracing);

  if (enableTracing) {
    clack.log.info(
      `Tracing will be enabled with tracesSampleRate: 1.0, which captures every trace. Lower it in production.`,
    );
  }

  // profilesSampleRate profiles a share of the sampled traces, so profiling
  // does nothing without tracing.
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
  Sentry.setTag("enable-profiling", enableProfiling);

  // Ask if user wants to enable Logs
  const enableLogs = await askFlagQuestion("logs", {
    enabledHint: "See https://docs.sentry.io/platforms/react-native/logs/",
  });
  Sentry.setTag("enable-logs", enableLogs);

  if (enableLogs) {
    clack.log.info(
      `Logs will be enabled with default settings. You can send logs using the Sentry.logger APIs.`,
    );
  }

  // Ask if user wants to enable Session Replay
  const enableSessionReplay = await askFlagQuestion("replay", {
    enabledHint:
      "See https://docs.sentry.io/platforms/react-native/session-replay/",
  });
  Sentry.setTag("enable-session-replay", enableSessionReplay);

  if (enableSessionReplay) {
    clack.log.info(
      getReplaySettingsMessage(
        projectData.replaySampleRates,
        `replaysSessionSampleRate: ${projectData.replaySampleRates.sessionSampleRate}, replaysOnErrorSampleRate: ${projectData.replaySampleRates.onErrorSampleRate}`,
      ),
    );
    clack.log.message(
      "By default, all text content, images, and webviews will be masked for privacy. You can customize this in your code later.",
    );
  }

  // Ask if user wants to enable the User Feedback Widget
  const enableFeedbackWidget = await askFlagQuestion("feedback", {
    enabledHint:
      "See https://docs.sentry.io/platforms/react-native/user-feedback/",
  });
  Sentry.setTag("enable-feedback-widget", enableFeedbackWidget);

  if (enableFeedbackWidget) {
    clack.log.info(
      `The User Feedback Widget will be enabled with default settings. You can show the widget by calling Sentry.showFeedbackWidget() in your code.`,
    );
  }

  const setUpReactNavigation = shouldSetUpReactNavigation(
    enableTracing,
    packageJson,
  );
  Sentry.setTag("set-up-react-navigation", setUpReactNavigation);

  await traceStep("patch-app-js", () =>
    addSentryInit(
      {
        dsn: selectedProject.keys[0].dsn.public,
        enableSessionReplay,
        replaySampleRates: projectData.replaySampleRates,
        enableFeedbackWidget,
        enableLogs,
        enableTracing,
        enableProfiling,
      },
      setUpReactNavigation ? { sdkVersion } : undefined,
    ),
  );

  await traceStep("patch-app-js-wrap", () => wrapRootComponent());

  if (isExpo) {
    await traceStep("patch-expo-app-config", () =>
      patchExpoAppConfig(cliConfig),
    );
    await traceStep("add-expo-env-local", () => addExpoEnvLocal(cliConfig));
  }

  if (isExpo) {
    await traceStep("patch-metro-config", addSentryToExpoMetroConfig);
  } else {
    await traceStep("patch-metro-config", patchMetroWithSentryConfig);
  }

  if (isExpo && (await isExpoCNG())) {
    Sentry.setTag("expo-cng", true);
    clack.log.info(
      `Detected Expo Continuous Native Generation (CNG) setup. Skipping native files patching.`,
    );
  } else {
    await patchNativeFiles({ cliConfig, sdkVersion, rnVersion, selfHosted });
  }

  await runPrettierIfInstalled({ cwd: undefined });

  // Offer optional project-scoped MCP config for Sentry with org and project scope
  await offerProjectScopedMcpConfig(
    selectedProject.organization.slug,
    selectedProject.slug,
  );

  const confirmedFirstException = await confirmFirstSentryException(
    orgSlug,
    projectId,
  );

  Sentry.setTag("user-confirmed-first-error", confirmedFirstException);

  if (confirmedFirstException === "skipped") {
    clack.outro(
      `${chalk.green("Sentry is set up!")} Send a test event with the snippet above, then check that it arrived in Sentry:
   ${chalk.cyan(buildProjectIssuesUrl(orgSlug, projectId))}

   ${chalk.dim(
     "If you encounter any issues, let us know here: https://github.com/getsentry/sentry-react-native/issues",
   )}`,
    );
  } else if (confirmedFirstException) {
    clack.outro(
      `${chalk.green("Everything is set up!")}

   ${chalk.dim(
     "If you encounter any issues, let us know here: https://github.com/getsentry/sentry-react-native/issues",
   )}`,
    );
  } else {
    clack.outro(
      chalk.dim(
        "Let us know here: https://github.com/getsentry/sentry-react-native/issues",
      ),
    );
  }
}

/**
 * Shows how to send a test event, then asks whether it arrived; Ctrl+C exits
 * the wizard. Returns `"skipped"` without asking when stdin is not a
 * terminal (`< /dev/null`, CI, a coding agent's shell): the setup is already
 * done, and the question only confirms it, so it doesn't stop the run.
 */
export async function confirmFirstSentryException(
  orgSlug: string,
  projectId: string,
): Promise<boolean | "skipped"> {
  const issuesStreamUrl = buildProjectIssuesUrl(orgSlug, projectId);

  clack.log
    .step(`To make sure everything is set up correctly, put the following code snippet into your application.
The snippet will create a button that, when tapped, sends a test event to Sentry.

After that check your project issues:

${chalk.cyan(issuesStreamUrl)}`);

  // We want the code snippet to be easily copy-pasteable, without any clack artifacts
  clack.rawOutput(
    chalk.greenBright(`
<Button title='Try!' onPress={ () => { Sentry.captureException(new Error('First error')) }}/>
`),
  );

  const sent = await abortIfCancelled(
    clack.atTerminal.confirm({
      followUp:
        "Send a test event with the button above, then check your project's issues.",
      message: `Have you successfully sent a test event?`,
    }),
  );
  return sent ?? "skipped";
}

/**
 * Writes `ios/` and `android/sentry.properties` and patches the native
 * projects that exist. Builds read the org and project from those files, so
 * they stay committed. When the SDK reads `.env.sentry-build-plugin`, the
 * auth token goes there, gitignored, instead of into them.
 */
export async function patchNativeFiles({
  cliConfig,
  sdkVersion,
  rnVersion,
  selfHosted,
}: {
  cliConfig: RNCliSetupConfigContent;
  sdkVersion: string | undefined;
  rnVersion: string | undefined;
  selfHosted: boolean;
}): Promise<void> {
  const patchIos = existsSync("ios");
  const patchAndroid = existsSync("android");
  const propertiesFiles = [
    ...(patchIos ? [IOS_SENTRY_PROPERTIES] : []),
    ...(patchAndroid ? [ANDROID_SENTRY_PROPERTIES] : []),
  ];
  if (propertiesFiles.length === 0) {
    return;
  }

  const tokenInDotEnv =
    !!sdkVersion &&
    fulfillsVersionRange({
      version: sdkVersion,
      acceptableVersions: `>=${RN_SDK_DOTENV_MIN_VERSION}`,
      canBeLatest: true,
    });
  Sentry.setTag(
    "auth-token-location",
    tokenInDotEnv ? SENTRY_DOT_ENV_FILE : SENTRY_PROPERTIES_FILE,
  );

  let propertiesConfig: CliSetupConfigContent = cliConfig;
  let filesWithEarlierToken: string[] = [];
  let placeholderToken = false;
  if (tokenInDotEnv) {
    filesWithEarlierToken = propertiesFiles.filter(hasAuthTokenLine);
    await addDotEnvSentryBuildPluginFile(cliConfig.authToken);
    placeholderToken = await dotEnvHasPlaceholderToken(cliConfig.authToken);
    Sentry.setTag("auth-token-placeholder", placeholderToken);
    propertiesConfig = {
      org: cliConfig.org,
      project: cliConfig.project,
      url: selfHosted ? cliConfig.url : undefined,
    };
  }

  if (patchIos) {
    Sentry.setTag("patch-ios", true);
    await traceStep("patch-xcode-files", () =>
      patchXcodeFiles(propertiesConfig, rnVersion, sdkVersion),
    );
  }
  if (patchAndroid) {
    Sentry.setTag("patch-android", true);
    await traceStep("patch-android-files", () =>
      patchAndroidFiles(propertiesConfig),
    );
  }

  const settingsUrl = chalk.cyan(
    buildAuthTokenSettingsUrl(cliConfig.org, cliConfig.url),
  );
  const files = propertiesFiles.map((file) => chalk.cyan(file)).join(" and ");
  const several = propertiesFiles.length > 1;
  const envVar = chalk.cyan(AUTH_TOKEN_ENV_VAR);
  const dotEnvFile = chalk.cyan(SENTRY_DOT_ENV_FILE);
  if (!tokenInDotEnv) {
    const reason = sdkVersion
      ? `${RN_SDK_PACKAGE}@${sdkVersion} doesn't read the token from ${dotEnvFile}`
      : `The wizard couldn't detect your ${RN_SDK_PACKAGE} version`;
    clack.log.warn(
      `${files} ${several ? "hold" : "holds"} your auth token and ${several ? "aren't" : "isn't"} gitignored, since builds read the org and project from ${several ? "them" : "it"}, so committing ${several ? "them" : "it"} commits the token. ${reason}. To keep the token out of git, upgrade ${RN_SDK_PACKAGE} to ${RN_SDK_DOTENV_MIN_VERSION} or later and run the wizard again, or remove the ${chalk.cyan("auth.token")} line and set ${envVar} instead, with a token from:\n${settingsUrl}`,
    );
    return;
  }

  const propertiesNote = `The wizard put only the ${propertiesConfig.url ? "org, project and server URL" : "org and project"} in ${files}, so commit ${several ? "those" : "that"}.`;
  if (placeholderToken) {
    clack.log.warn(
      `${dotEnvFile} holds a placeholder auth token (${chalk.cyan(`"${DUMMY_AUTH_TOKEN}"`)}), so Release builds fail at the Sentry upload until you replace it with a token from:\n${settingsUrl}\n${dotEnvFile} is gitignored. ${propertiesNote} In CI, set ${envVar}.`,
    );
  } else {
    clack.log.info(
      `The wizard put the auth token in ${dotEnvFile}, which is gitignored. ${propertiesNote} In CI, set ${envVar} to a token from:\n${settingsUrl}`,
    );
  }
  for (const file of filesWithEarlierToken) {
    clack.log.warn(
      `${chalk.cyan(file)} already has an ${chalk.cyan("auth.token")} line from an earlier setup, so the file may already be committed with the token. The wizard didn't change it. Remove the line, since builds now read the token from ${dotEnvFile}, and if the file was pushed, rotate the token at:\n${settingsUrl}`,
    );
  }
}

/**
 * Whether `.env.sentry-build-plugin` ends up with the placeholder token. The
 * file keeps a token it already had, so that one counts, not this run's
 * `authToken`. When the file can't be read, `authToken` decides.
 */
async function dotEnvHasPlaceholderToken(authToken: string): Promise<boolean> {
  const file = path.join(process.cwd(), SENTRY_DOT_ENV_FILE);
  if (!(await isRegularFile(file))) {
    return authToken === DUMMY_AUTH_TOKEN;
  }
  const contents = await readFile(file, "utf8");
  const token = /^\s*SENTRY_AUTH_TOKEN\s*=(.*)$/m.exec(contents)?.[1]?.trim();
  return token === DUMMY_AUTH_TOKEN;
}

/** Whether `file`, relative to the cwd, has an `auth.token` line. */
function hasAuthTokenLine(file: string): boolean {
  return (
    existsSync(file) &&
    propertiesCliSetupConfig.likelyAlreadyHasAuthToken(
      readFileSync(file, "utf8"),
    )
  );
}

async function patchXcodeFiles(
  config: CliSetupConfigContent,
  rnVersion: string | undefined,
  sdkVersion: string | undefined,
) {
  await addSentryCliConfig(config, {
    ...propertiesCliSetupConfig,
    name: "source maps and iOS debug files",
    filename: IOS_SENTRY_PROPERTIES,
    gitignore: false,
  });

  const xcodeProjectPath = await traceStep("find-xcode-project", () =>
    findXcodeProject(),
  );

  // `react-native spm add --deintegrate` keeps a Podfile that `pod install`
  // cannot parse.
  const usesSwiftPM =
    !!xcodeProjectPath && usesSwiftPMAutolinking(xcodeProjectPath);
  Sentry.setTag(
    "ios-dependency-manager",
    usesSwiftPM ? "swiftpm" : "cocoapods",
  );

  if (usesSwiftPM) {
    clack.log.info(
      `The iOS project uses Swift Package Manager. The wizard does not change the ${chalk.cyan(
        "Podfile",
      )} and does not run ${chalk.cyan("pod install")}.`,
    );
  } else {
    // The RNSentry pod is a Swift pod. Before SDK 8.40.0, below React Native
    // 0.79 it needs `use_modular_headers!` in the Podfile to integrate as a
    // static library. Patch it before `pod install` so the install succeeds
    // now and any later manual `pod install` keeps working.
    if (usesCocoaPod("ios") && needsModularHeaders(rnVersion, sdkVersion)) {
      traceStep("add-modular-headers", () => addModularHeaders("ios"));
    }

    if (platform() === "darwin") {
      if (await confirmPodInstall()) {
        await traceStep("pod-install", () => podInstall("ios"));
      } else {
        clack.log.info(
          `Run ${chalk.cyan("cd ios && pod install")} before building.`,
        );
      }
    }
  }

  Sentry.setTag(
    "xcode-project-status",
    xcodeProjectPath ? "found" : "not-found",
  );
  if (!xcodeProjectPath) {
    clack.log.warn(
      `Could not find an Xcode project file in ${chalk.cyan("ios/")}.`,
    );
    return;
  }

  const [xcodeProject, buildPhasesMap] = traceStep(
    "parse-xcode-project",
    () => {
      const project = xcode.project(xcodeProjectPath);
      project.parseSync();

      const map = getValidExistingBuildPhases(project);
      return [project, map];
    },
  );
  Sentry.setTag("xcode-project-status", "parsed");

  await traceStep("patch-bundle-phase", async () => {
    const bundlePhase = findBundlePhase(buildPhasesMap);
    Sentry.setTag(
      "xcode-bundle-phase-status",
      bundlePhase ? "found" : "not-found",
    );

    await patchBundlePhase(
      bundlePhase,
      addSentryWithBundledScriptsToBundleShellScript,
    );

    Sentry.setTag("xcode-bundle-phase-status", "patched");
  });

  traceStep("add-debug-files-upload-phase", () => {
    const debugFilesUploadPhaseExists =
      !!findDebugFilesUploadPhase(buildPhasesMap);
    Sentry.setTag(
      "xcode-debug-files-upload-phase-status",
      debugFilesUploadPhaseExists ? "already-exists" : undefined,
    );

    addDebugFilesUploadPhaseWithBundledScripts(xcodeProject, {
      debugFilesUploadPhaseExists,
    });

    Sentry.setTag("xcode-debug-files-upload-phase-status", "added");
  });

  traceStep("write-xcode-project", () => {
    writeXcodeProject(xcodeProjectPath, xcodeProject);
  });
  Sentry.setTag("xcode-project-status", "patched");
}

export async function patchAndroidFiles(config: CliSetupConfigContent) {
  await addSentryCliConfig(config, {
    ...propertiesCliSetupConfig,
    name: "source maps",
    filename: ANDROID_SENTRY_PROPERTIES,
    gitignore: false,
  });

  const appBuildGradlePath = await traceStep("find-app-build-gradle", () =>
    findAppBuildGradle(),
  );
  Sentry.setTag(
    "app-build-gradle-status",
    appBuildGradlePath ? "found" : "not-found",
  );
  if (!appBuildGradlePath) {
    clack.log.warn(
      `Could not find Android ${chalk.cyan("app/build.gradle")} file.`,
    );
    return;
  }

  const appBuildGradle = traceStep("read-app-build-gradle", () =>
    readFileSync(appBuildGradlePath, "utf-8"),
  );
  const includesSentry =
    doesAppBuildGradleIncludeRNSentryGradlePlugin(appBuildGradle);
  if (includesSentry) {
    Sentry.setTag("app-build-gradle-status", "already-includes-sentry");
    clack.log.warn(
      `Android ${chalk.cyan("app/build.gradle")} file already includes Sentry.`,
    );
    return;
  }

  const patchedAppBuildGradle = traceStep("add-rn-sentry-gradle-plugin", () =>
    addRNSentryGradlePlugin(appBuildGradle),
  );
  if (!doesAppBuildGradleIncludeRNSentryGradlePlugin(patchedAppBuildGradle)) {
    Sentry.setTag(
      "app-build-gradle-status",
      "failed-to-add-rn-sentry-gradle-plugin",
    );
    clack.log.warn(
      `Could not add Sentry RN Gradle Plugin to ${chalk.cyan(
        "app/build.gradle",
      )}.`,
    );
    return;
  }

  const writeResult = traceStep("write-app-build-gradle", () =>
    writeAppBuildGradle(appBuildGradlePath, patchedAppBuildGradle),
  );
  if (writeResult === "failed") {
    Sentry.setTag(
      "app-build-gradle-status",
      "failed-to-write-rn-sentry-gradle-plugin",
    );
    clack.log.warn(
      `Could not add Sentry RN Gradle Plugin to ${chalk.cyan(
        "app/build.gradle",
      )}.`,
    );
    return;
  }
  if (writeResult === "unchanged") {
    return;
  }

  Sentry.setTag("app-build-gradle-status", "added-rn-sentry-gradle-plugin");
  clack.log.success(
    `Added Sentry RN Gradle Plugin to ${chalk.bold("app/build.gradle")}.`,
  );
  clack.log.success(
    chalk.green(`Android ${chalk.cyan("app/build.gradle")} saved.`),
  );
}

async function confirmPodInstall(): Promise<boolean> {
  return await traceStep("confirm-pod-install", async () => {
    const continueWithPodInstall = await askFlagQuestion("pod-install", {
      enabledHint:
        "Recommended for smaller projects, this might take several minutes",
      disabledHint: "I'll do it later",
    });
    Sentry.setTag("continue-with-pod-install", continueWithPodInstall);
    return continueWithPodInstall;
  });
}
