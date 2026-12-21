/**
 * Patch a React Native iOS project's build phases: run the bundle phase
 * through the SDK's `sentry-xcode.sh` and add a debug-file upload phase.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { debug } from "../utils/debug.js";
import { reportCliError } from "../../error-reporting.js";
import { clack } from "../utils/clack/prompts.js";
import chalk from "chalk";
import {
  makeCodeSnippet,
  showCopyPasteInstructions,
} from "../utils/clack/index.js";
import type { Project } from "xcode";

type BuildPhase = { shellScript: string };
type BuildPhaseMap = Record<string, BuildPhase>;

export function getValidExistingBuildPhases(
  xcodeProject: Project,
): BuildPhaseMap {
  const map: BuildPhaseMap = {};
  const raw = xcodeProject.hash.project.objects.PBXShellScriptBuildPhase ?? {};
  for (const [key, val] of Object.entries(raw)) {
    // Skip the `<id>_comment` entries, and phases without a script.
    if (typeof val !== "string" && typeof val.shellScript === "string") {
      map[key] = val as BuildPhase;
    }
  }

  return map;
}

export class ErrorPatchSnippet {
  snippet: string;

  constructor(snippet: string) {
    this.snippet = snippet;
  }
}

export async function patchBundlePhase(
  bundlePhase: BuildPhase | undefined,
  patch: (script: string) => string | ErrorPatchSnippet,
) {
  if (!bundlePhase) {
    clack.log.warn(
      `Could not find ${chalk.cyan(
        "Bundle React Native code and images",
      )} build phase.`,
    );
    return;
  }

  const bundlePhaseIncludesSentry = doesBundlePhaseIncludeSentry(bundlePhase);
  if (bundlePhaseIncludesSentry) {
    clack.log.info(
      `Build phase ${chalk.cyan(
        "Bundle React Native code and images",
      )} already includes Sentry.`,
    );
    return;
  }

  const script: string = JSON.parse(bundlePhase.shellScript);
  const patchedScript = patch(script);
  if (patchedScript instanceof ErrorPatchSnippet) {
    await showCopyPasteInstructions({
      filename: "Xcode project",
      codeSnippet: patchedScript.snippet,
      hint: `Apply in the 'Bundle React Native code and images' build phase`,
    });
    return;
  }
  bundlePhase.shellScript = JSON.stringify(patchedScript);
  clack.log.success(
    `Patched Build phase ${chalk.cyan("Bundle React Native code and images")}.`,
  );
}

/**
 * The "Bundle React Native code and images" phase: the one that runs React
 * Native's `react-native-xcode.sh`, or the SDK's `sentry-xcode.sh` that an
 * earlier wizard run put in its place.
 */
export function findBundlePhase(buildPhases: BuildPhaseMap) {
  return Object.values(buildPhases).find((buildPhase) =>
    buildPhase.shellScript.match(
      /\/scripts\/(?:react-native|sentry)-xcode\.sh/i,
    ),
  );
}

export function doesBundlePhaseIncludeSentry(buildPhase: BuildPhase) {
  const containsSentryCliRNCommand = !!buildPhase.shellScript.match(
    /\bsentry(?:-cli)?\s+react-native\s+xcode\b/i,
  );
  const containsBundledScript =
    buildPhase.shellScript.includes("sentry-xcode.sh");
  return containsSentryCliRNCommand || containsBundledScript;
}

export function addSentryWithBundledScriptsToBundleShellScript(
  script: string,
): string | ErrorPatchSnippet {
  let patchedScript = script;
  const isLikelyPlainReactNativeScript = script.includes("$REACT_NATIVE_XCODE");
  if (isLikelyPlainReactNativeScript) {
    patchedScript = script
      .replaceAll("REACT_NATIVE_XCODE", "SENTRY_XCODE")
      .replace(
        "react-native/scripts/react-native-xcode.sh",
        "@sentry/react-native/scripts/sentry-xcode.sh",
      )
      // that might be needed for older versions of React Native (< 0.81)
      .replace(
        "$REACT_NATIVE_PATH/scripts/react-native-xcode.sh",
        "$REACT_NATIVE_PATH/../@sentry/react-native/scripts/sentry-xcode.sh",
      );
  }

  // A whole word, so `expo/scripts/...` and `@expo/cli` match but a plain
  // React Native script that runs `export` does not.
  const isLikelyExpoScript = /\bexpo\b/.test(script);
  if (isLikelyExpoScript) {
    const SENTRY_REACT_NATIVE_XCODE_PATH =
      "`\"$NODE_BINARY\" --print \"require('path').dirname(require.resolve('@sentry/react-native/package.json')) + '/scripts/sentry-xcode.sh'\"`";
    patchedScript = script.replace(
      /^.*?(packager|scripts)\/react-native-xcode\.sh\s*(\\'\\\\")?/m,
      (match: string) => `/bin/sh ${SENTRY_REACT_NATIVE_XCODE_PATH} ${match}`,
    );
  }

  if (patchedScript === script) {
    // No changes were made
    clack.log.error(
      `Failed to patch ${chalk.cyan(
        "Bundle React Native code and images",
      )} build phase.`,
    );
    reportCliError(
      new Error(
        `Failed to patch 'Bundle React Native code and images' build phase.`,
      ),
    );
    if (isLikelyExpoScript) {
      return new ErrorPatchSnippet(
        makeCodeSnippet(true, (unchanged, plus, _minus) => {
          return unchanged(
            `${plus(
              `/bin/sh \`"$NODE_BINARY" --print "require('path').dirname(require.resolve('@sentry/react-native/package.json')) + '/scripts/sentry-xcode.sh'"\``,
            )} \`"$NODE_BINARY" --print "require('path').dirname(require.resolve('react-native/package.json')) + '/scripts/react-native-xcode.sh'"\``,
          );
        }),
      );
    }
    // plain react-native
    return new ErrorPatchSnippet(
      makeCodeSnippet(true, (unchanged, plus, _minus) => {
        return unchanged(`WITH_ENVIRONMENT="$REACT_NATIVE_PATH/scripts/xcode/with-environment.sh"
REACT_NATIVE_XCODE="$REACT_NATIVE_PATH/scripts/react-native-xcode.sh"

/bin/sh -c "$WITH_ENVIRONMENT ${plus(
          `\\"/bin/sh ../node_modules/@sentry/react-native/scripts/sentry-xcode.sh `,
        )}$REACT_NATIVE_XCODE${plus(`\\"`)}"
`);
      }),
    );
  }

  return patchedScript;
}

/**
 * Loads `NODE_BINARY` from `.xcode.env` the way React Native's
 * `with-environment.sh` does: Xcode started from the Dock has no `node` on
 * `PATH`. Swift Package Manager projects have no `PODS_ROOT`, so it falls
 * back to `SRCROOT`, as React Native's SPM build phases do.
 *
 * The same as `LOAD_XCODE_ENV` in the SDK's Expo plugin
 * (`@sentry/react-native` `plugin/src/withSentryIOS.ts`).
 */
const LOAD_XCODE_ENV = `XCODE_ENV_DIR="\${PODFILE_DIR:-\${PODS_ROOT:+$PODS_ROOT/..}}"
XCODE_ENV_PATH="\${XCODE_ENV_DIR:-$SRCROOT}/.xcode.env"
[ -f "$XCODE_ENV_PATH" ] && . "$XCODE_ENV_PATH"
[ -f "$XCODE_ENV_PATH.local" ] && . "$XCODE_ENV_PATH.local"
`;

/**
 * The path of the SDK's debug files upload script, resolved with Node from
 * the app's own `node_modules`, so it works when `@sentry/react-native` is
 * hoisted to a parent `node_modules` (monorepos), where a fixed
 * `../node_modules/...` path doesn't exist.
 */
const SENTRY_XCODE_DEBUG_FILES_PATH =
  "`\"${NODE_BINARY:-node}\" --print \"require('path').dirname(require.resolve('@sentry/react-native/package.json')) + '/scripts/sentry-xcode-debug-files.sh'\"`";

/**
 * The "Upload Debug Symbols to Sentry" build phase's script: the same as the
 * SDK's Expo plugin writes (`getDebugFilesUploadScript`). The path is quoted
 * so a project path with spaces stays one argument.
 */
export const DEBUG_FILES_UPLOAD_SCRIPT = `${LOAD_XCODE_ENV}/bin/sh "${SENTRY_XCODE_DEBUG_FILES_PATH}"`;

export function addDebugFilesUploadPhaseWithBundledScripts(
  xcodeProject: Project,
  { debugFilesUploadPhaseExists }: { debugFilesUploadPhaseExists: boolean },
) {
  if (debugFilesUploadPhaseExists) {
    clack.log.warn(
      `Build phase ${chalk.cyan(
        "Upload Debug Symbols to Sentry",
      )} already exists.`,
    );
    return;
  }

  xcodeProject.addBuildPhase(
    [],
    "PBXShellScriptBuildPhase",
    "Upload Debug Symbols to Sentry",
    null,
    {
      shellPath: "/bin/sh",
      shellScript: DEBUG_FILES_UPLOAD_SCRIPT,
    },
  );
  clack.log.success(
    `Added Build phase ${chalk.cyan("Upload Debug Symbols to Sentry")}.`,
  );
}

export function findDebugFilesUploadPhase(
  buildPhasesMap: Record<string, BuildPhase>,
): [key: string, buildPhase: BuildPhase] | undefined {
  return Object.entries(buildPhasesMap).find(([_, buildPhase]) => {
    const containsCliDebugUpload =
      typeof buildPhase !== "string" &&
      !!buildPhase.shellScript.match(
        /\bsentry-cli\s+(?:upload-dsym|debug-files\s+upload)\b|\bsentry\s+debug-files?\s+upload\b/,
      );
    const containsBundledDebugUpload =
      typeof buildPhase !== "string" &&
      buildPhase.shellScript.includes("sentry-xcode-debug-files.sh");
    return containsCliDebugUpload || containsBundledDebugUpload;
  });
}

// React Native SwiftPM autolinking adds a local package at this path.
export function usesSwiftPMAutolinking(xcodeProjectPath: string): boolean {
  try {
    return /relativePath = "?build\/generated\/autolinking"?;/.test(
      readFileSync(xcodeProjectPath, "utf-8"),
    );
  } catch (error) {
    // An unreadable project is treated as not using SwiftPM autolinking.
    debug(error);
    return false;
  }
}

export function writeXcodeProject(
  xcodeProjectPath: string,
  xcodeProject: Project,
) {
  try {
    const newContent = xcodeProject.writeSync();
    const currentContent = readFileSync(xcodeProjectPath, "utf-8");
    if (newContent === currentContent) {
      return;
    }

    writeFileSync(xcodeProjectPath, newContent, "utf-8");
    clack.log.success(
      chalk.green(
        `Xcode project ${chalk.cyan(xcodeProjectPath)} changes saved.`,
      ),
    );
  } catch (error) {
    clack.log.error(
      `Error while writing Xcode project ${chalk.cyan(xcodeProjectPath)}`,
    );
    debug(error);
    reportCliError(new Error("Error while writing Xcode project"), {
      tags: {
        "error-code": String(
          (error as NodeJS.ErrnoException).code ?? "unknown",
        ),
      },
    });
  }
}
