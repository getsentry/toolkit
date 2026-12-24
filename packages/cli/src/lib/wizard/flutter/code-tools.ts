/**
 * Edits of a Flutter project: adds the Sentry packages and plugin options to
 * `pubspec.yaml` and the SDK init to `main.dart`, as string edits that keep
 * the user's formatting, and writes the plugin's `sentry.properties`.
 */

import {
  appendFileSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { reportCliError } from "../../error-reporting.js";
import { WizardExitError } from "../../errors.js";
import { clack } from "../utils/clack/prompts.js";
import chalk from "chalk";
import {
  sentryImport,
  foundationImport,
  pubspecOptions,
  sentryProperties,
  initSnippet,
  dartDouble,
} from "./templates.js";
import { featureSelectionPrompt } from "../utils/clack/index.js";
import { gitignoreHasEntry } from "../../git.js";
import {
  DEFAULT_REPLAY_SAMPLE_RATES,
  getReplaySettingsMessage,
  type ReplaySampleRates,
} from "../utils/replay-sample-rates.js";

/** Matches the `sentry_flutter` entry of a `pubspec.yaml`. */
export const SENTRY_FLUTTER_DEPENDENCY = /^[ \t]*sentry_flutter:/m;

export function patchPubspec(
  pubspecFile: string | null,
  sentryDartFlutterVersion: string,
  sentryDartPluginVersion: string,
  project: string,
  org: string,
): boolean {
  try {
    if (!pubspecFile) {
      throw new Error("pubspec.yaml is not provided or invalid.");
    }

    let pubspecContent = readFileSync(pubspecFile, "utf8");

    if (!SENTRY_FLUTTER_DEPENDENCY.test(pubspecContent)) {
      pubspecContent = addToSection(
        pubspecContent,
        "dependencies",
        getDependenciesLocation(pubspecContent),
        `  sentry_flutter: ${sentryDartFlutterVersion}\n`,
      );

      clack.log.success(
        chalk.greenBright(
          `${chalk.bold("sentry_flutter")} added to pubspec.yaml`,
        ),
      );
    } else {
      clack.log.success(
        chalk.greenBright(
          `${chalk.bold("sentry_flutter")} is already included in pubspec.yaml`,
        ),
      );
    }

    if (!/^[ \t]*sentry_dart_plugin:/m.test(pubspecContent)) {
      pubspecContent = addToSection(
        pubspecContent,
        "dev_dependencies",
        getDevDependenciesLocation(pubspecContent),
        `  sentry_dart_plugin: ${sentryDartPluginVersion}\n`,
      );

      clack.log.success(
        chalk.greenBright(
          `${chalk.bold("sentry_dart_plugin")} added to pubspec.yaml`,
        ),
      );
    } else {
      clack.log.success(
        chalk.greenBright(
          `${chalk.bold(
            "sentry_dart_plugin",
          )} is already included in pubspec.yaml`,
        ),
      );
    }

    if (!/^sentry:/m.test(pubspecContent)) {
      pubspecContent += "\n";
      pubspecContent += pubspecOptions(project, org, {
        uploadSourceMaps: hasWebPlatform(path.dirname(pubspecFile)),
      });

      clack.log.success(
        chalk.greenBright(
          `${chalk.bold("sentry plugin configuration")} added to pubspec.yaml`,
        ),
      );
    } else {
      clack.log.success(
        chalk.greenBright(
          `${chalk.bold(
            "sentry plugin configuration",
          )} is already included in pubspec.yaml`,
        ),
      );
    }

    writeFileSync(pubspecFile, pubspecContent, "utf8");

    return true;
  } catch (error) {
    clack.log.warn(`Failed to read/write ${chalk.cyan("pubspec.yaml")} file.`);
    reportCliError(error);
    return false;
  }
}

/** Whether the Flutter project in `projectDir` builds for web: it has a `web/` folder. */
export function hasWebPlatform(projectDir: string): boolean {
  return (
    statSync(path.join(projectDir, "web"), {
      throwIfNoEntry: false,
    })?.isDirectory() ?? false
  );
}

export function addProperties(pubspecFile: string | null, authToken: string) {
  try {
    if (!pubspecFile) {
      throw new Error("pubspec.yaml is not provided or invalid.");
    }

    const pubspecDir = path.dirname(pubspecFile);
    const sentryPropertiesFileName = "sentry.properties";
    const sentryPropertiesFile = path.join(
      pubspecDir,
      sentryPropertiesFileName,
    );
    const sentryPropertiesContent = sentryProperties(authToken);

    writeFileSync(sentryPropertiesFile, sentryPropertiesContent, "utf8");

    const gitignoreFile = path.join(pubspecDir, ".gitignore");
    if (!existsSync(gitignoreFile)) {
      writeFileSync(gitignoreFile, `${sentryPropertiesFileName}\n`, "utf8");
    } else if (
      !gitignoreHasEntry(
        readFileSync(gitignoreFile, "utf8"),
        sentryPropertiesFileName,
      )
    ) {
      appendFileSync(gitignoreFile, `\n${sentryPropertiesFileName}\n`);
    }
    return true;
  } catch (error) {
    clack.log.warn(`Failed to read/write ${chalk.cyan("pubspec.yaml")} file.`);
    reportCliError(error);
    return false;
  }
}

export async function patchMain(
  mainFile: string | undefined,
  dsn: string,
  replaySampleRates: ReplaySampleRates,
): Promise<boolean> {
  // No main.dart is an expected project state: the caller shows the
  // snippet to add by hand.
  if (!mainFile) {
    return false;
  }
  try {
    let mainContent = readFileSync(mainFile, "utf8");
    if (matchesCode(mainContent, /\bSentryFlutter\.init\(/g)) {
      // sentry is already configured
      clack.log.success(
        chalk.greenBright(
          `${chalk.bold("main.dart")} already has Sentry configured.`,
        ),
      );
      return true;
    }

    const selectedFeatures = await featureSelectionPrompt([
      {
        id: "tracing",
        flag: "tracing",
        enabledHint: "recommended",
      },
      {
        id: "replay",
        flag: "replay",
        enabledHint: "recommended",
      },
    ] as const);
    mainContent = patchMainContent(
      dsn,
      mainContent,
      selectedFeatures,
      replaySampleRates,
    );
    if (!mainContent.includes("SentryFlutter.init(")) {
      // No `runApp(...);` to wrap: the caller shows the snippet to add by hand.
      return false;
    }

    if (selectedFeatures.replay) {
      clack.log.info(
        getReplaySettingsMessage(
          replaySampleRates,
          `options.replay.sessionSampleRate: ${dartDouble(replaySampleRates.sessionSampleRate)}, options.replay.onErrorSampleRate: ${dartDouble(replaySampleRates.onErrorSampleRate)}`,
        ),
      );
      clack.log.message(
        "By default, all text content, images, and webviews will be masked for privacy. You can customize this in your code later.",
      );
    }

    writeFileSync(mainFile, mainContent, "utf8");

    clack.log.success(
      chalk.greenBright(
        `Patched ${chalk.bold(
          "main.dart",
        )} with the Sentry setup and test error snippet.`,
      ),
    );

    return true;
  } catch (error) {
    if (error instanceof WizardExitError) {
      throw error;
    }
    clack.log.warn(`Failed to read/write ${chalk.cyan("main.dart")} file.`);
    reportCliError(error);
    return false;
  }
}

export function patchMainContent(
  dsn: string,
  mainContent: string,
  selectedFeatures: {
    tracing: boolean;
    replay: boolean;
  },
  replaySampleRates: ReplaySampleRates = DEFAULT_REPLAY_SAMPLE_RATES,
): string {
  const missingImports =
    (matchesCode(mainContent, FOUNDATION_IMPORT) ? "" : foundationImport) +
    (matchesCode(mainContent, SENTRY_IMPORT) ? "" : sentryImport);
  if (missingImports) {
    const importIndex = getLastImportLineLocation(mainContent);
    mainContent =
      mainContent.slice(0, importIndex) +
      missingImports +
      mainContent.slice(importIndex);
  }

  mainContent = arrowMainToBlock(mainContent);

  mainContent = replaceRunAppCalls(mainContent, (runAppArgs) =>
    initSnippet(dsn, selectedFeatures, runAppArgs, replaySampleRates),
  );

  // Make the `main` function async if it's not already
  const source = mainContent;
  mainContent = source.replace(
    /(?:Future<void>|void)\s+main\s*\(([^)]*)\)\s*\{/g,
    (match, params: string, offset: number) =>
      isCode(source, offset) ? `Future<void> main(${params}) async {` : match,
  );

  return mainContent;
}

/**
 * Rewrite an expression-bodied `main` (`void main() => runApp(...);`) as a
 * block, so the init snippet's statements fit in it.
 */
function arrowMainToBlock(source: string): string {
  const arrowMains =
    /(?:Future<void>|void)\s+main\s*\(([^)]*)\)\s*(?:async\s*)?=>/g;
  let arrowMain = arrowMains.exec(source);
  while (arrowMain && !isCode(source, arrowMain.index)) {
    arrowMain = arrowMains.exec(source);
  }
  if (!arrowMain) {
    return source;
  }
  const bodyStart = arrowMain.index + arrowMain[0].length;
  const bodyEnd = scanCode(
    source,
    bodyStart,
    (char, depth) => char === ";" && depth === 0,
  );
  if (bodyEnd === -1) {
    return source;
  }
  const params = arrowMain[1] ?? "";
  const body = source.slice(bodyStart, bodyEnd).trim();
  return `${source.slice(0, arrowMain.index)}Future<void> main(${params}) async {\n  ${body};\n}${source.slice(bodyEnd + 1)}`;
}

/**
 * Replace each `runApp(...);` statement with `replace(<its arguments>)`,
 * matching the call's own closing parenthesis.
 */
function replaceRunAppCalls(
  source: string,
  replace: (runAppArgs: string) => string,
): string {
  const runAppCall = /\brunApp\s*\(/g;
  let result = "";
  let cursor = 0;
  for (
    let match = runAppCall.exec(source);
    match;
    match = runAppCall.exec(source)
  ) {
    if (!isCode(source, match.index)) {
      continue;
    }
    const open = match.index + match[0].length - 1;
    const close = scanCode(
      source,
      open,
      (char, depth) => char === ")" && depth === 0,
    );
    if (close === -1) {
      break;
    }
    const semicolon = /^\s*;/.exec(source.slice(close + 1));
    if (!semicolon) {
      continue;
    }
    result +=
      source.slice(cursor, match.index) +
      replace(source.slice(open + 1, close));
    cursor = close + 1 + semicolon[0].length;
    runAppCall.lastIndex = cursor;
  }
  return result + source.slice(cursor);
}

const SENTRY_IMPORT =
  /import\s+['"]package:sentry_flutter\/sentry_flutter\.dart['"]/g;

/**
 * An import of `foundation.dart` that makes `kDebugMode` visible: without a
 * prefix, and without a `show` list that leaves it out.
 */
const FOUNDATION_IMPORT =
  /import\s+['"]package:flutter\/foundation\.dart['"]\s*(?:show\s[^;]*\bkDebugMode\b[^;]*)?;/g;

/** Whether the global `pattern` matches outside every comment and string. */
function matchesCode(source: string, pattern: RegExp): boolean {
  pattern.lastIndex = 0;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    if (isCode(source, match.index)) {
      return true;
    }
  }
  return false;
}

/** Whether `index` is outside every comment and string in `source`. */
function isCode(source: string, index: number): boolean {
  return scanCode(source, 0, (_char, _depth, i) => i >= index) === index;
}

/**
 * Index of the first character from `start` where `stop(char, depth, index)` holds,
 * where `depth` counts open brackets after `char`. Skips strings and comments.
 * Returns -1 when there is none, or when a bracket closes below `start`'s level.
 */
function scanCode(
  source: string,
  start: number,
  stop: (char: string, depth: number, index: number) => boolean,
): number {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const char = source.charAt(i);
    if (char === "'" || char === '"') {
      i = endOfString(source, i);
      continue;
    }
    if (source.startsWith("//", i)) {
      i = source.indexOf("\n", i);
      if (i === -1) {
        return -1;
      }
      continue;
    }
    if (source.startsWith("/*", i)) {
      i = source.indexOf("*/", i);
      if (i === -1) {
        return -1;
      }
      i += 1;
      continue;
    }
    if ("([{".includes(char)) {
      depth++;
    } else if (")]}".includes(char)) {
      depth--;
    }
    if (stop(char, depth, i)) {
      return i;
    }
    if (depth < 0) {
      return -1;
    }
  }
  return -1;
}

/** Index of the closing quote of the Dart string starting at `start`. */
function endOfString(source: string, start: number): number {
  const quote = source.charAt(start);
  const delimiter = source.startsWith(quote.repeat(3), start)
    ? quote.repeat(3)
    : quote;
  for (let i = start + delimiter.length; i < source.length; i++) {
    if (source.charAt(i) === "\\") {
      i++;
    } else if (source.startsWith(delimiter, i)) {
      return i + delimiter.length - 1;
    }
  }
  return source.length;
}

/**
 * Offset of the line after the last import, past its LF or CRLF, where new
 * imports go.
 */
export function getLastImportLineLocation(sourceCode: string): number {
  const importRegex = /import\s+['"].*['"].*;/gim;
  let importIndex = 0;
  for (
    let match = importRegex.exec(sourceCode);
    match;
    match = importRegex.exec(sourceCode)
  ) {
    if (isCode(sourceCode, match.index)) {
      const end = match.index + match[0].length;
      importIndex = end + (sourceCode.startsWith("\r\n", end) ? 2 : 1);
    }
  }
  return importIndex;
}

/** Offset of the line after the `dependencies:` header, or -1 without one. */
export function getDependenciesLocation(sourceCode: string): number {
  const dependencyRegex = /^dependencies:[ \t]*(?:#[^\r\n]*)?\r?$/gim;
  return getLastReqExpLocation(sourceCode, dependencyRegex);
}

/** Offset of the line after the `dev_dependencies:` header, or -1 without one. */
export function getDevDependenciesLocation(sourceCode: string): number {
  const dependencyRegex = /^dev_dependencies:[ \t]*(?:#[^\r\n]*)?\r?$/gim;
  return getLastReqExpLocation(sourceCode, dependencyRegex);
}

// Helper

/**
 * Insert `entry` at `index`, the start of the `section` body, or append the
 * section with `entry` when `index` is -1 (the pubspec has no such section).
 */
function addToSection(
  content: string,
  section: string,
  index: number,
  entry: string,
): string {
  if (index === -1) {
    const separator = content.endsWith("\n") || content === "" ? "" : "\n";
    return `${content}${separator}\n${section}:\n${entry}`;
  }
  if (index > content.length) {
    return `${content}\n${entry}`;
  }
  return content.slice(0, index) + entry + content.slice(index);
}

function getLastReqExpLocation(sourceCode: string, regExp: RegExp): number {
  let match = regExp.exec(sourceCode);
  let importIndex = -1;
  while (match) {
    importIndex = match.index + match[0].length + 1;
    match = regExp.exec(sourceCode);
  }
  return importIndex;
}
