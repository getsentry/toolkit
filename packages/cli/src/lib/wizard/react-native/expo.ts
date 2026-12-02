/**
 * Expo support for the React Native wizard: detect continuous native
 * generation, and add the Sentry config plugin to the Expo config.
 */

import { clack } from "../utils/clack/prompts.js";
import { debug } from "../utils/debug.js";
import { reportCliError } from "../../error-reporting.js";
import chalk from "chalk";
import { existsSync, promises } from "node:fs";
import { EOL } from "node:os";

import { Sentry } from "../telemetry.js";
import {
  makeCodeSnippet,
  resolvePackageJsonFromProject,
  showCopyPasteInstructions,
} from "../utils/clack/index.js";
import {
  hasPackageInstalled,
  type PackageDotJson,
} from "../utils/package-json.js";
import { type RNCliSetupConfigContent } from "./react-native-wizard.js";
import { traceStep } from "../telemetry.js";
import { isFolderInGitignore } from "./git.js";
import { findFile } from "../../fs-utils.js";

export const SENTRY_EXPO_PLUGIN_NAME = "@sentry/react-native/expo";
export const DEPRECATED_SENTRY_EXPO_PLUGIN_NAME = "sentry-expo";
/**
 * The plugin entry `npx expo install @sentry/react-native` adds to `app.json`:
 * the package's root plugin, without the org, project and URL options.
 */
const SENTRY_PACKAGE_PLUGIN_NAME = "@sentry/react-native";

export const SENTRY_PLUGIN_FUNCTION_NAME = "withSentry";

const APP_JSON = "app.json";
/**
 * Extensions of the dynamic Expo config, `app.config.*`, in the order Expo
 * resolves them. When one exists, Expo reads it instead of `app.json`.
 */
const DYNAMIC_APP_CONFIG_EXTENSIONS = [
  ".ts",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs",
  ".js",
] as const;

export interface AppConfigJson {
  expo?: {
    plugins?: Array<string | [string, undefined | Record<string, unknown>]>;
  };
}

/**
 * Whether to install the SDK with `npx expo install`, which picks the version
 * that matches the project's Expo SDK: in an Expo project whose `expo` package
 * is installed. `npx expo install` reads the Expo SDK version from that
 * package and fails without it, as in a fresh clone before `npm install`.
 */
export function canInstallWithExpo(packageJson: PackageDotJson): boolean {
  return (
    hasPackageInstalled("expo", packageJson) &&
    resolvePackageJsonFromProject("expo") !== null
  );
}

export function printSentryExpoMigrationOutro(): void {
  clack.outro(
    `Deprecated ${chalk.cyan(
      "sentry-expo",
    )} package installed in your dependencies. Please follow the migration guide at ${chalk.cyan(
      "https://docs.sentry.io/platforms/react-native/migration/sentry-expo/",
    )}`,
  );
}

/**
 * Adds the Sentry Expo plugin to the project's Expo config. Patches
 * `app.json`, unless the project has a dynamic config (`app.config.ts`,
 * `app.config.js`, ...), which Expo reads instead; then it shows the
 * plugin entry to add to that file.
 */
export async function patchExpoAppConfig(options: RNCliSetupConfigContent) {
  const hint =
    "This ensures auto upload of source maps during native app build.";

  const dynamicConfigPath = await findFile(
    "app.config",
    DYNAMIC_APP_CONFIG_EXTENSIONS,
  );
  if (dynamicConfigPath) {
    Sentry.setTag("app-config-file-status", "dynamic-config");
    clack.log.info(
      `Expo reads ${chalk.cyan(dynamicConfigPath)} instead of ${chalk.cyan(
        APP_JSON,
      )}, so the wizard can't add the Sentry Expo plugin for you.`,
    );
    return await showCopyPasteInstructions({
      filename: dynamicConfigPath,
      codeSnippet: getSentryDynamicAppConfigCodeSnippet(
        dynamicConfigPath,
        options,
      ),
      hint: `Add the highlighted entry to \`plugins\` in your existing config and keep the rest of it. ${hint}`,
    });
  }

  function showInstructions() {
    return showCopyPasteInstructions({
      filename: APP_JSON,
      codeSnippet: getSentryAppConfigJsonCodeSnippet(options),
      hint,
    });
  }

  const appJsonExists = existsSync(APP_JSON);

  Sentry.setTag(
    "app-config-file-status",
    appJsonExists ? "found" : "not-found",
  );
  if (!appJsonExists) {
    return await showInstructions();
  }

  const outcome = await patchAppConfigJson(APP_JSON, options);
  if (outcome === "error") {
    Sentry.setTag("app-config-file-status", "patch-error");
    clack.log.error(`Unable to patch ${chalk.cyan(APP_JSON)}.`);
    return await showInstructions();
  }
}

async function patchAppConfigJson(
  path: string,
  options: RNCliSetupConfigContent,
): Promise<"patched" | "already-configured" | "error"> {
  const appConfigContent = await promises.readFile(path, { encoding: "utf-8" });
  const result = traceStep("app-config-json-patch", () =>
    addWithSentryToAppConfigJson(appConfigContent, options),
  );
  if (result.status !== "patched") {
    return result.status;
  }

  try {
    await promises.writeFile(path, result.content);
  } catch (error) {
    Sentry.setTag("app-config-file-status", "json-write-error");
    clack.log.error(`Unable to write ${chalk.cyan(path)}.`);
    reportCliError(new Error(`Unable to write '${path}'.`));
    return "error";
  }
  Sentry.setTag("app-config-file-status", "json-write-success");
  clack.log.success(`Added Sentry Expo plugin to ${chalk.cyan(path)}.`);
  return "patched";
}

/** The outcome of adding the Sentry Expo plugin to `app.json` content. */
type AppConfigJsonPatchResult =
  | { status: "patched"; content: string }
  | { status: "already-configured" }
  | { status: "error" };

export function addWithSentryToAppConfigJson(
  appConfigContent: string,
  options: RNCliSetupConfigContent,
): AppConfigJsonPatchResult {
  function alreadyConfigured(): AppConfigJsonPatchResult {
    Sentry.setTag("app-config-file-status", "already-patched");
    clack.log.info(
      `The Sentry Expo plugin is already set up in ${chalk.cyan(APP_JSON)}.`,
    );
    return { status: "already-configured" };
  }

  function invalidFormat(message: string): AppConfigJsonPatchResult {
    Sentry.setTag("app-config-file-status", "invalid-json");
    clack.log.error(
      `${message} ${chalk.cyan(APP_JSON)}. Make sure it has a valid format!`,
    );
    return { status: "error" };
  }

  let parsedAppConfig: AppConfigJson;
  try {
    parsedAppConfig = JSON.parse(appConfigContent);
  } catch (error) {
    reportCliError(new Error(`Error parsing '${APP_JSON}'`));
    return invalidFormat("Unable to parse your");
  }

  if (
    parsedAppConfig.expo !== undefined &&
    !isPlainObject(parsedAppConfig.expo)
  ) {
    return invalidFormat("Unable to find expo in your");
  }
  if (
    parsedAppConfig.expo?.plugins !== undefined &&
    !Array.isArray(parsedAppConfig.expo.plugins)
  ) {
    return invalidFormat("Unable to find expo plugins in your");
  }

  parsedAppConfig.expo = parsedAppConfig.expo ?? {};
  const plugins = parsedAppConfig.expo.plugins ?? [];
  parsedAppConfig.expo.plugins = plugins;

  const pluginName = (plugin: unknown) =>
    Array.isArray(plugin) ? plugin[0] : plugin;
  const configured = plugins.some((plugin) => {
    const name = pluginName(plugin);
    if (
      name === SENTRY_EXPO_PLUGIN_NAME ||
      name === DEPRECATED_SENTRY_EXPO_PLUGIN_NAME
    ) {
      return true;
    }
    // The package's root plugin counts only once it has options.
    return (
      name === SENTRY_PACKAGE_PLUGIN_NAME &&
      Array.isArray(plugin) &&
      isPlainObject(plugin[1])
    );
  });
  if (configured) {
    return alreadyConfigured();
  }

  const sentryPlugin: [string, Record<string, unknown>] = [
    SENTRY_EXPO_PLUGIN_NAME,
    {
      url: options.url,
      project: options.project,
      organization: options.org,
    },
  ];
  // `npx expo install` added the plugin without its options: configure it
  // in place instead of listing the Sentry plugin twice.
  const unconfiguredIndex = plugins.findIndex(
    (plugin) => pluginName(plugin) === SENTRY_PACKAGE_PLUGIN_NAME,
  );
  if (unconfiguredIndex >= 0) {
    plugins[unconfiguredIndex] = sentryPlugin;
  } else {
    plugins.push(sentryPlugin);
  }

  return {
    status: "patched",
    content: JSON.stringify(parsedAppConfig, null, 2) + EOL,
  };
}

export function getSentryAppConfigJsonCodeSnippet({
  url,
  project,
  org,
}: Omit<RNCliSetupConfigContent, "authToken">) {
  return makeCodeSnippet(true, (unchanged, plus, _minus) => {
    return unchanged(`{
  "expo": {
    "name": "my app",
    "plugins": [
      ${plus(`[
        "@sentry/react-native/expo",
        {
          "url": "${url}",
          "project": "${project}",
          "organization": "${org}"
        }
      ]`)}
    ]
  }
}`);
  });
}

/**
 * The plugin entry to add to a dynamic Expo config. `.js` and `.cjs` configs
 * use CommonJS, as in Expo's docs; the others are ES modules or TypeScript.
 */
function getSentryDynamicAppConfigCodeSnippet(
  configPath: string,
  { url, project, org }: Omit<RNCliSetupConfigContent, "authToken">,
) {
  const isCommonJs = configPath.endsWith(".js") || configPath.endsWith(".cjs");
  const exportStatement = isCommonJs ? "module.exports =" : "export default";
  return makeCodeSnippet(true, (unchanged, plus, _minus) => {
    return unchanged(`${exportStatement} {
  expo: {
    name: "my app",
    plugins: [
      ${plus(`[
        "@sentry/react-native/expo",
        {
          url: "${url}",
          project: "${project}",
          organization: "${org}",
        },
      ],`)}
    ],
  },
};`);
  });
}

/**
 * Checks whether the given value is a plain object (as opposed to something like a class instance or a primitive).
 * vendored from @sentry/utils to avoid registering the dependency.
 */
function isPlainObject(what: unknown): boolean {
  return Object.prototype.toString.call(what) === "[object Object]";
}

/**
 * Checks if the project is using Expo's Config Plugins (CNG)
 * It checks by checking if the native folders are in gitignore or not
 * If native folders are in gitignore then we can skip the native properties file step
 */
export const isExpoCNG = async (): Promise<boolean> => {
  const iOSExists = existsSync("ios");
  const androidExists = existsSync("android");

  const anyNativeFolderExists = iOSExists || androidExists;

  if (!anyNativeFolderExists) {
    // Definitely CNG and using prebuild steps
    return true;
  }

  try {
    const [isIosInGitIgnore, isAndroidInGitIgnore] = await Promise.all([
      iOSExists ? isFolderInGitignore("ios") : Promise.resolve(true), // If the folder doesn't exist, we can consider it as ignored
      androidExists ? isFolderInGitignore("android") : Promise.resolve(true),
    ]);

    return isIosInGitIgnore && isAndroidInGitIgnore;
  } catch (error) {
    // Without a readable .gitignore, assume the native folders are committed.
    debug(error);
    return false;
  }
};
