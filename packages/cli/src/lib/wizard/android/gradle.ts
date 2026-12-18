/**
 * Gradle edits of the Android wizard: picks the app module, adds the Sentry
 * Android Gradle plugin and its `sentry {}` block, and reads the namespace.
 */

import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { lt, valid } from "semver";
import { abortIfCancelled, askForItemSelection } from "../utils/clack/index.js";
import {
  FALLBACK_PLUGIN_VERSION,
  plugin,
  pluginKts,
  pluginsBlock,
  pluginsBlockKts,
  sourceContext,
  sourceContextKts,
} from "./templates.js";
import { isPermissionError } from "../../fs-utils.js";
import { type ExecuteError, execute } from "../utils/bash.js";
import { debug } from "../utils/debug.js";
import { Sentry } from "../telemetry.js";
import { clack } from "../utils/clack/prompts.js";
import chalk from "chalk";
import { fetchSdkVersion } from "../../release-registry.js";
import { isRegularFile } from "../../fs-utils.js";
import {
  normalizeCatalogAlias,
  readCatalogLibraries,
  readCatalogPluginIds,
} from "./version-catalog.js";

/** The plugin id of an Android application module. */
const ANDROID_APPLICATION_PLUGIN_ID = "com.android.application";

/** Matches the application plugin named literally, as `id("com.android.application")`. */
const LITERAL_APPLICATION_PLUGIN_RE =
  /\(?["']com\.android\.application["']\)?(?!.*\S)/;

/** Matches a `/* … *\/` comment. */
const BLOCK_COMMENT_RE = /\/\*[\s\S]*?\*\//g;

/** Matches a `//` comment at the start of a line or after whitespace (not `https://`). */
const LINE_COMMENT_RE = /(^|\s)\/\/.*$/gm;

/** Captures the body of a `plugins {}` block. */
const PLUGINS_BLOCK_RE = /\bplugins\s*\{([^{}]*)\}/g;

/**
 * Captures the accessor and the rest of the line of a catalog plugin, as
 * `android.application` in `alias(libs.plugins.android.application)` (Kotlin)
 * or `alias libs.plugins.android.application` (Groovy).
 */
const CATALOG_ALIAS_RE = /\balias\s*\(?\s*libs\.plugins\.([\w.]+)\s*\)?(.*)$/gm;

/** Matches `apply false` after a plugin, which declares it without applying it. */
const APPLY_FALSE_RE = /^\s*\.?\s*apply\s*\(?\s*false\b/;

/** Matches the start of a `defaultConfig {` block. */
const DEFAULT_CONFIG_RE = /\bdefaultConfig\s*\{/g;

/** Matches an `applicationId` assignment (not `applicationIdSuffix` or `testApplicationId`). */
const APPLICATION_ID_RE = /\bapplicationId\b[ \t]*(?:=|\(|["'\w$])/;

/**
 * The root project's `gradle/libs.versions.toml`, or `undefined` when there
 * is none or it can't be read.
 */
async function readVersionCatalog(
  projectDir: string,
): Promise<string | undefined> {
  const catalogFile = path.join(projectDir, "gradle", "libs.versions.toml");
  if (!(await isRegularFile(catalogFile, "readVersionCatalog"))) {
    return undefined;
  }
  try {
    return readFileSync(catalogFile, "utf8");
  } catch (error) {
    // Callers treat an unreadable catalog like a missing one.
    debug(error);
    return undefined;
  }
}

/**
 * The normalized catalog aliases ({@link normalizeCatalogAlias}) whose plugin
 * is `com.android.application`, from the root project's
 * `gradle/libs.versions.toml`. Empty when there is no catalog.
 */
async function androidApplicationAliases(
  projectDir: string,
): Promise<Set<string>> {
  const catalog = await readVersionCatalog(projectDir);
  if (catalog === undefined) {
    // Without the catalog, only the other checks can find the app module.
    return new Set();
  }
  const aliases = new Set<string>();
  for (const [alias, id] of readCatalogPluginIds(catalog)) {
    if (id === ANDROID_APPLICATION_PLUGIN_ID) {
      aliases.add(alias);
    }
  }
  return aliases;
}

/** The bodies of the `defaultConfig {}` blocks of a build script. */
function defaultConfigBlocks(script: string): string[] {
  const blocks: string[] = [];
  for (const match of script.matchAll(DEFAULT_CONFIG_RE)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (end < script.length && depth > 0) {
      if (script[end] === "{") {
        depth += 1;
      } else if (script[end] === "}") {
        depth -= 1;
      }
      end += 1;
    }
    blocks.push(script.slice(start, end - 1));
  }
  return blocks;
}

/**
 * Whether a build script applies `com.android.application` through one of
 * the catalog `aliases` in a `plugins {}` block. `apply false` (as in the root
 * project's build script) doesn't apply it.
 */
function appliesCatalogAlias(script: string, aliases: Set<string>): boolean {
  if (aliases.size === 0) {
    return false;
  }
  for (const [, body = ""] of script.matchAll(PLUGINS_BLOCK_RE)) {
    for (const [, accessor = "", rest = ""] of body.matchAll(
      CATALOG_ALIAS_RE,
    )) {
      if (
        aliases.has(normalizeCatalogAlias(accessor)) &&
        !APPLY_FALSE_RE.test(rest)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Whether a build script belongs to an Android application module: it names
 * `com.android.application` literally, applies it through a version catalog
 * alias, or sets an `applicationId` in `defaultConfig`, which library modules
 * don't have.
 */
function isAppModule(script: string, catalogAliases: Set<string>): boolean {
  if (LITERAL_APPLICATION_PLUGIN_RE.test(script)) {
    return true;
  }
  const code = script
    .replace(BLOCK_COMMENT_RE, "")
    .replace(LINE_COMMENT_RE, "$1");
  return (
    appliesCatalogAlias(code, catalogAliases) ||
    defaultConfigBlocks(code).some((block) => APPLICATION_ID_RE.test(block))
  );
}

/**
 * A Gradle project may contain multiple modules, some of them may be applications, some of them may be libraries.
 * We are only interested in applications. For example:
 *
 * myproject/
 *   app/
 *   lib1/
 *   lib2/
 *   wearApp/
 *
 * In this case^ we are interested in app/ and wearApp/
 *
 * @param buildGradleFiles the build.gradle(.kts) paths of the project, relative to `projectDir`
 * @param projectDir the root project, whose `gradle/libs.versions.toml` resolves plugin aliases
 * @returns the selected project for setting up
 */
export async function selectAppFile(
  buildGradleFiles: string[],
  projectDir: string,
): Promise<string> {
  const catalogAliases = await androidApplicationAliases(projectDir);
  const appFiles = buildGradleFiles.filter((file) =>
    isAppModule(
      readFileSync(path.resolve(projectDir, file), "utf8"),
      catalogAliases,
    ),
  );

  if (appFiles.length === 0) {
    Sentry.setTag("custom-build-logic", true);
    const appFile = await abortIfCancelled(
      clack.text({
        id: "gradle-build-file",
        message: `Unable to find your app's directory. 
        Please enter the relative path to your app's build.gradle file from the root project`,
        placeholder: "app/build.gradle.kts",
        validate(value) {
          if (!value.includes(".gradle") || !existsSync(value)) {
            return `Not a valid gradle file.`;
          }
          return undefined;
        },
      }),
    );
    return appFile;
  }

  let appFile: string;
  const [onlyAppFile] = appFiles;
  if (appFiles.length === 1 && onlyAppFile) {
    Sentry.setTag("multiple-projects", false);
    appFile = onlyAppFile;
  } else {
    Sentry.setTag("multiple-projects", true);
    appFile = (
      await askForItemSelection(
        appFiles,
        "Which project do you want to add Sentry to?",
        "gradle-project",
      )
    ).value;
  }
  Sentry.setTag("custom-build-logic", false);
  return appFile;
}

/**
 * What {@link addGradlePlugin} did. `gradleCheck` is how the `./gradlew` run
 * that verifies the edited build went: `skipped` when the wizard did not run
 * it, because the plugin was already there or could not be added.
 * `addedVersion` is the plugin version the wizard wrote in this run, the
 * registry's latest or {@link FALLBACK_PLUGIN_VERSION}: `undefined` when it
 * wrote none, because the project already had the plugin (whose version the
 * wizard doesn't read) or the file can't be written.
 */
export type GradlePluginResult = { addedVersion: string | undefined } & (
  | { pluginAdded: false; gradleCheck: "skipped" }
  | { pluginAdded: true; gradleCheck: "passed" | "skipped" }
  | { pluginAdded: true; gradleCheck: "failed"; gradleOutput: string }
);

/**
 * Patches a build.gradle(.kts) file that contains `com.android.application` plugin.
 * There are multiple cases we have to handle here:
 *   - An existing `plugins {}` block:
 *     - We just have to add our plugin inside the block
 *   - No existing `plugins {}` block
 *     - We have to add the entire block in the beginning of the file, BUT *after imports*
 *
 * For example (2nd case):
 *
 * ```
 * import net.ltgt.gradle.errorprone.errorprone
 *
 * // our plugins block goes here <--
 * plugins {
 *   id("io.sentry.android.gradle") version "6.0.0"
 * }
 *
 * apply(plugin = "com.android.application")
 *
 * android {
 *   ...
 * }
 * ```
 *
 * In the end we run `./gradlew` to verify the config is build-able and not broken.
 *
 * @param appFile the selected Gradle application project
 * @returns whether the plugin is in `appFile`, and how the Gradle check went
 */
export async function addGradlePlugin(
  appFile: string,
  orgSlug: string,
  projectSlug: string,
): Promise<GradlePluginResult> {
  const gradleScript = readFileSync(appFile, "utf8");

  if (/\(?["']io\.sentry\.android\.gradle["']\)?/.test(gradleScript)) {
    // sentry gradle plugin is already installed
    clack.log.success(
      chalk.greenBright(
        `${chalk.bold(
          "Sentry Gradle plugin",
        )} is already added to the project.`,
      ),
    );
    maybeAddSourceContextConfig(appFile, gradleScript, orgSlug, projectSlug);
    return {
      pluginAdded: true,
      gradleCheck: "skipped",
      addedVersion: undefined,
    };
  }

  const pluginVersion =
    (await fetchSdkVersion("sentry.java.android.gradle-plugin")) ??
    FALLBACK_PLUGIN_VERSION;
  const pluginsBlockMatch = /plugins\s*{[^{}]*}/.exec(gradleScript);
  let newGradleScript;
  if (!pluginsBlockMatch) {
    // no "plugins {}" block, we can just add our own after imports
    const regex = /^import\s.*$/gm;
    let importsMatch = regex.exec(gradleScript);
    let insertIndex = 0;
    while (importsMatch) {
      insertIndex = importsMatch.index + importsMatch[0].length + 1;
      importsMatch = regex.exec(gradleScript);
    }

    if (appFile.endsWith(".kts")) {
      newGradleScript =
        gradleScript.slice(0, insertIndex) +
        pluginsBlockKts(pluginVersion) +
        gradleScript.slice(insertIndex);
    } else {
      newGradleScript =
        gradleScript.slice(0, insertIndex) +
        pluginsBlock(pluginVersion) +
        gradleScript.slice(insertIndex);
    }
  } else {
    const insertIndex =
      pluginsBlockMatch.index + pluginsBlockMatch[0].length - 1;
    if (appFile.endsWith(".kts")) {
      newGradleScript =
        gradleScript.slice(0, insertIndex) +
        pluginKts(pluginVersion) +
        gradleScript.slice(insertIndex);
    } else {
      newGradleScript =
        gradleScript.slice(0, insertIndex) +
        plugin(pluginVersion) +
        gradleScript.slice(insertIndex);
    }
  }
  try {
    writeFileSync(appFile, newGradleScript, "utf8");
  } catch (error) {
    // A read-only build script is the user's environment, not a CLI bug.
    if (!isPermissionError(error)) {
      throw error;
    }
    debug(error);
    return {
      pluginAdded: false,
      gradleCheck: "skipped",
      addedVersion: undefined,
    };
  }

  maybeAddSourceContextConfig(appFile, newGradleScript, orgSlug, projectSlug);

  const buildSpinner = clack.spinner();
  // cmd.exe can't run `./gradlew`; the Windows wrapper is gradlew.bat.
  const gradlew = process.platform === "win32" ? "gradlew.bat" : "./gradlew";

  buildSpinner.start(
    `Running ${gradlew} to verify changes (this may take a few minutes)...`,
  );

  try {
    await execute(gradlew);
    buildSpinner.stop(
      chalk.greenBright(
        `${chalk.bold("Sentry Gradle plugin")} added to the project.`,
      ),
    );
  } catch (error) {
    // The build fails for reasons outside the plugin (the shell's JDK, no
    // network, an already broken project), so the caller warns and goes on
    // instead of reporting it.
    debug(error);
    buildSpinner.stop(`${gradlew} failed.`, 2);
    return {
      pluginAdded: true,
      gradleCheck: "failed",
      gradleOutput: gradleErrorOutput(error),
      addedVersion: pluginVersion,
    };
  }

  return {
    pluginAdded: true,
    gradleCheck: "passed",
    addedVersion: pluginVersion,
  };
}

/** How many lines of Gradle's error output the wizard shows. */
const GRADLE_OUTPUT_LINES = 20;

/**
 * The last lines of a failed Gradle run's error output, where Gradle prints
 * "FAILURE: Build failed with an exception" and what went wrong. Falls back
 * to the error message when the run wrote nothing to stderr, such as when
 * the shell could not start `./gradlew`.
 */
function gradleErrorOutput(error: unknown): string {
  const { stderr, message } = error as Partial<ExecuteError>;
  const output = stderr?.trim() || message?.trim() || String(error);
  return output.split(/\r?\n/).slice(-GRADLE_OUTPUT_LINES).join("\n");
}

/**
 * Looks for the applications packageName (namespace) in the specified build.gradle(.kts) file.
 *
 * ```
 * android {
 *   namespace 'my.package.name' <-- this is what we extract
 *
 *   compileSdkVersion = 31
 *   ...
 * }
 * ```
 * @param appFile
 * @returns the packageName(namespace) of the app if available
 */
export function getNamespace(appFile: string): string | undefined {
  const gradleScript = readFileSync(appFile, "utf8");

  const namespaceMatch = /namespace\s*=?\s*['"]([^'"]+)['"]/i.exec(
    gradleScript,
  );
  if (!namespaceMatch || namespaceMatch.length <= 1) {
    clack.log.warn("Unable to determine application package name.");
    return undefined;
  }

  const namespace = namespaceMatch[1];
  return namespace;
}

/**
 * First Sentry Android Gradle plugin release that installs sentry-android
 * 8.58.0 or later.
 */
const FIRST_DATA_COLLECTION_PLUGIN_VERSION = "6.23.0";

/** First sentry-android release that reads the `io.sentry.data-collection.*` manifest keys. */
const FIRST_DATA_COLLECTION_SDK_VERSION = "8.58.0";

/** The group of the Sentry SDK artifacts. */
const SDK_GROUP = "io.sentry";

/**
 * SDK artifacts that set the app's sentry-android version when it declares
 * one. The plugin doesn't install the SDK then.
 */
const SDK_ARTIFACTS = ["sentry-android", "sentry-android-core", "sentry-bom"];

const SDK_ARTIFACT_PATTERN = SDK_ARTIFACTS.join("|");

/** `io.sentry:<artifact>` with an optional `:<version>`, in quotes. */
const SDK_COORDINATE_RE = new RegExp(
  `["']io\\.sentry:(${SDK_ARTIFACT_PATTERN})(?::([^"']*))?["']`,
  "g",
);

/** An SDK artifact name alone in quotes, as in Gradle's map notation (`name: 'sentry-android'`). */
const SDK_ARTIFACT_NAME_RE = new RegExp(`["'](${SDK_ARTIFACT_PATTERN})["']`);

/** An SDK artifact that the app declares. */
type DeclaredSdk = {
  artifact: string;
  /**
   * The version as written. `undefined` when none is written, so a BOM sets
   * it. `null` when it can't be read, such as a rich catalog version or map
   * notation.
   */
  version: string | null | undefined;
};

/**
 * Whether the sentry-android SDK that the app builds with is known to read
 * the `io.sentry.data-collection.*` manifest keys (8.58.0 and later). Older
 * SDKs ignore those keys, so the wizard writes them only when this holds:
 *
 * - The wizard added the plugin in this run. The version of a plugin the
 *   project already had is unknown.
 * - The app declares no SDK artifact itself and the added plugin is 6.23.0 or
 *   later, so the plugin installs an SDK that reads the keys; or every SDK
 *   artifact it declares, in its build script or in
 *   `gradle/libs.versions.toml`, has a readable version of 8.58.0 or later.
 *
 * A catalog entry counts whether or not the app uses it.
 *
 * @param appFile the app's build.gradle(.kts)
 * @param projectDir the root project, which holds `gradle/libs.versions.toml`
 * @param addedPluginVersion {@link GradlePluginResult.addedVersion}
 */
export async function sdkReadsDataCollection(
  appFile: string,
  projectDir: string,
  addedPluginVersion: string | undefined,
): Promise<boolean> {
  if (!addedPluginVersion) {
    return false;
  }
  const declared = [
    ...buildScriptSdks(readFileSync(appFile, "utf8")),
    ...(await catalogSdks(projectDir)),
  ];
  if (declared.length === 0) {
    return isAtLeast(addedPluginVersion, FIRST_DATA_COLLECTION_PLUGIN_VERSION);
  }
  const bomSetsVersion = declared.some(
    (sdk) => sdk.artifact === "sentry-bom" && sdk.version !== undefined,
  );
  return declared.every((sdk) =>
    sdk.version === undefined
      ? bomSetsVersion
      : isAtLeast(sdk.version, FIRST_DATA_COLLECTION_SDK_VERSION),
  );
}

/** Whether `version` is a readable version at or above `minimum`. */
function isAtLeast(version: string | null, minimum: string): boolean {
  return version !== null && valid(version) !== null && !lt(version, minimum);
}

/**
 * SDK artifacts that a build script declares as `group:name[:version]`
 * strings. A version that isn't a plain version, such as `$sentryVersion`,
 * fails {@link isAtLeast}. Map notation counts as unreadable.
 */
function buildScriptSdks(script: string): DeclaredSdk[] {
  const sdks: DeclaredSdk[] = [...script.matchAll(SDK_COORDINATE_RE)].map(
    ([, artifact = "", version]) => ({ artifact, version }),
  );
  const named = SDK_ARTIFACT_NAME_RE.exec(script)?.[1];
  if (named) {
    sdks.push({ artifact: named, version: null });
  }
  return sdks;
}

/** SDK artifacts in the `[libraries]` of the root project's version catalog. */
async function catalogSdks(projectDir: string): Promise<DeclaredSdk[]> {
  const catalog = await readVersionCatalog(projectDir);
  if (catalog === undefined) {
    return [];
  }
  return readCatalogLibraries(catalog).flatMap(({ module, version }) => {
    const [group, artifact = ""] = module.split(":");
    return group === SDK_GROUP && SDK_ARTIFACTS.includes(artifact)
      ? [{ artifact, version }]
      : [];
  });
}

/**
 * Adds source context configuration to the gradleScript if `sentry {}` block is not yet configured,
 *
 * @param appFile
 * @param gradleScript
 */
function maybeAddSourceContextConfig(
  appFile: string,
  gradleScript: string,
  orgSlug: string,
  projectSlug: string,
) {
  if (!/sentry\s*\{[^}]*\}/i.test(gradleScript)) {
    // if no sentry {} block is configured, we add our own with source context enabled
    if (appFile.endsWith(".kts")) {
      appendFileSync(appFile, sourceContextKts(orgSlug, projectSlug), "utf8");
    } else {
      appendFileSync(appFile, sourceContext(orgSlug, projectSlug), "utf8");
    }
  }
}
