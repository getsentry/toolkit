/**
 * Make the Sentry bundler plugin for a bundler available in the project,
 * from an installed SDK that ships it or from `@sentry/bundler-plugins`.
 */

import chalk from "chalk";
import { lt, minVersion, satisfies } from "semver";

import { Sentry } from "../../telemetry.js";
import {
  getPackageDotJson,
  installPackage,
  printSdkV11MigrationGuideIfOutdated,
} from "../../utils/clack/index.js";
import { clack } from "../../utils/clack/prompts.js";
import { debug } from "../../utils/debug.js";
import { safeMinVersion } from "../../utils/semver.js";
import {
  getPackageVersion,
  hasPackageInstalled,
} from "../../utils/package-json.js";

export type Bundler = "vite" | "webpack" | "rollup" | "esbuild";

const BUNDLER_PLUGINS_PACKAGE = "@sentry/bundler-plugins";

/**
 * The first version whose plugins turn on source maps when the bundler's
 * setting is unset, and remove them after the upload: 11.12.0 for Rollup,
 * Vite and webpack, 11.13.0 for esbuild. The wizard's config changes leave the
 * setting unset, so older plugins would generate no source maps at all.
 */
const MIN_PLUGIN_VERSION = "11.13.0";

type SdkWithBundlerPlugins = {
  name: string;
  bundlers: Bundler[];
};

// SDKs that depend on @sentry/node come first so that we pick the
// top-level SDK when both are listed in package.json.
const SDKS_WITH_BUNDLER_PLUGINS: SdkWithBundlerPlugins[] = [
  { name: "@sentry/nestjs", bundlers: ["webpack"] },
  {
    name: "@sentry/aws-serverless",
    bundlers: ["esbuild"],
  },
  {
    name: "@sentry/node",
    bundlers: ["vite", "webpack", "rollup", "esbuild"],
  },
];

/**
 * Makes sure the Sentry bundler plugin for @param bundler is available in
 * the user's project and returns the module path to import it from.
 *
 * If an installed SDK ships the plugin, the SDK is updated to the latest v11
 * and the plugin is imported from the SDK. Otherwise, or if the user declines
 * the update and keeps a version older than `MIN_PLUGIN_VERSION`,
 * `@sentry/bundler-plugins` is installed as a dev dependency.
 * @param forceInstall is passed to the package manager for both installs.
 */
export async function ensureBundlerPlugin(
  bundler: Bundler,
  forceInstall?: boolean,
): Promise<string> {
  const packageJson = await getPackageDotJson();

  const sdk = SDKS_WITH_BUNDLER_PLUGINS.find(
    (candidate) =>
      candidate.bundlers.includes(bundler) &&
      hasPackageInstalled(candidate.name, packageJson),
  );

  if (sdk) {
    printSdkV11MigrationGuideIfOutdated(sdk.name, packageJson);

    await installPackage({
      packageName: `${sdk.name}@^11`,
      packageNameDisplayLabel: sdk.name,
      alreadyInstalled: true,
      forceInstall,
    });

    // The user may have declined the update, so re-read package.json to
    // learn which version is actually installed.
    const installedRange = getPackageVersion(
      sdk.name,
      await getPackageDotJson(),
    );

    if (isAtLeast(installedRange, MIN_PLUGIN_VERSION)) {
      Sentry.setTag("bundler-plugin-source", "sdk");
      return `${sdk.name}/${bundler}`;
    }
  }

  await installPackage({
    packageName: `${BUNDLER_PLUGINS_PACKAGE}@^11`,
    packageNameDisplayLabel: BUNDLER_PLUGINS_PACKAGE,
    alreadyInstalled: hasPackageInstalled(BUNDLER_PLUGINS_PACKAGE, packageJson),
    devDependency: true,
    forceInstall,
  });

  Sentry.setTag("bundler-plugin-source", "bundler-plugins");
  warnIfPluginGeneratesNoSourceMaps(
    getPackageVersion(BUNDLER_PLUGINS_PACKAGE, await getPackageDotJson()),
  );
  return `${BUNDLER_PLUGINS_PACKAGE}/${bundler}`;
}

/**
 * Warn when the user kept a `@sentry/bundler-plugins` version that doesn't
 * turn on source maps, because the build then uploads none.
 */
function warnIfPluginGeneratesNoSourceMaps(installedRange: string | undefined) {
  // Unparseable specifiers such as `latest` or `workspace:*` get no warning.
  const installedVersion = installedRange
    ? safeMinVersion(installedRange)
    : undefined;
  if (!installedVersion || !lt(installedVersion, MIN_PLUGIN_VERSION)) {
    return;
  }

  Sentry.setTag("bundler-plugin-generates-source-maps", false);
  clack.log.warn(
    `${chalk.cyan(BUNDLER_PLUGINS_PACKAGE)} ${installedRange} doesn't turn on source maps, so your build uploads none. Update it to ${MIN_PLUGIN_VERSION} or later, or turn on hidden source maps in your bundler config and set ${chalk.cyan(
      "sourcemaps: { delete: true }",
    )} in the plugin options.`,
  );
}

function isAtLeast(
  installedRange: string | undefined,
  requiredVersion: string,
): boolean {
  if (!installedRange) {
    return false;
  }

  try {
    const installedVersion = minVersion(installedRange)?.version;
    return (
      !!installedVersion &&
      satisfies(installedVersion, `>=${requiredVersion}`, {
        includePrerelease: true,
      })
    );
  } catch (error) {
    // An unparseable range can't be checked; fall back to the plugins package
    debug(error);
    return false;
  }
}
