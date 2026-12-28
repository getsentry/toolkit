/**
 * Detect CocoaPods in a React Native iOS project, enable modular headers, and
 * run `pod install`.
 */

import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { reportCliError } from "../../error-reporting.js";
import path from "node:path";
import { promisify } from "node:util";
import { Sentry } from "../telemetry.js";
import { clack } from "../utils/clack/prompts.js";
import chalk from "chalk";
import { lt } from "semver";
import { safeMinVersion } from "../utils/semver.js";

const execFileAsync = promisify(execFile);

/**
 * The first React Native version whose `React-hermes` pod defines a module
 * (facebook/react-native#50283), so the Swift `RNSentry` pod, which depends on
 * it, integrates without `use_modular_headers!`. On 0.78 and earlier,
 * `pod install` fails with "The Swift pod `RNSentry` depends upon
 * `React-hermes`, which does not define modules."
 */
const RN_MODULAR_PODS_VERSION = "0.79.0";

/**
 * The first `@sentry/react-native` version whose `RNSentry` pod no longer
 * depends on `React-hermes` (getsentry/sentry-react-native#7241), so it
 * integrates without `use_modular_headers!` on every React Native version.
 */
const RN_SDK_NO_MODULAR_HEADERS_VERSION = "8.40.0";

export function usesCocoaPod(projPath: string): boolean {
  return existsSync(path.join(projPath, "Podfile"));
}

/**
 * Whether the Podfile needs `use_modular_headers!` for the React Native and
 * `@sentry/react-native` versions in `package.json` (ranges such as
 * `^0.74.0`): not when the lowest SDK version allowed is 8.40.0 or later.
 * Otherwise, when the lowest React Native version allowed is below 0.79, or
 * when the React Native version is unknown.
 */
export function needsModularHeaders(
  rnVersionRange: string | undefined,
  sdkVersionRange: string | undefined,
): boolean {
  const lowestSdk = sdkVersionRange
    ? safeMinVersion(sdkVersionRange)
    : undefined;
  if (lowestSdk && !lt(lowestSdk, RN_SDK_NO_MODULAR_HEADERS_VERSION)) {
    return false;
  }
  const lowest = rnVersionRange ? safeMinVersion(rnVersionRange) : undefined;
  return !lowest || lt(lowest, RN_MODULAR_PODS_VERSION);
}

/**
 * Ensures `use_modular_headers!` is present in the Podfile.
 *
 * As of `@sentry/react-native` 8.19.0 the `RNSentry` pod ships Swift code (the
 * `RNSentryInternal` bridge over `SentrySDK.internal`, part of the migration to
 * the prebuilt `Sentry.xcframework`). CocoaPods refuses to integrate a Swift pod
 * that depends on a non-modular Objective-C pod (e.g. `React-hermes` on React
 * Native versions that don't modularize it by default) unless the Podfile opts
 * into module maps. Without it, `pod install` fails with:
 *
 *   [!] The following Swift pods cannot yet be integrated as static libraries:
 *   The Swift pod `RNSentry` depends upon `React-hermes`, which does not define
 *   modules. [...] you may set `use_modular_headers!` globally in your Podfile
 *
 * The SDK's own docs instruct users to add this line manually; we do it for them.
 *
 * @returns `true` if the Podfile already had (or now has) `use_modular_headers!`,
 *   `false` if there is no Podfile to patch.
 */
export function addModularHeaders(projPath: string): boolean {
  const podfile = path.join(projPath, "Podfile");

  if (!existsSync(podfile)) {
    return false;
  }

  const podContent = readFileSync(podfile, "utf8");

  if (/^\s*use_modular_headers!/m.test(podContent)) {
    // Already opted into modular headers, nothing to do.
    return true;
  }

  // Insert above the first `target '...' do` block, matching the placement the
  // SDK docs recommend. The `^\s*` anchor avoids matching commented-out targets.
  const targetMatch = /^([ \t]*)target\s+['"][^'"]+['"]\s+do/m.exec(podContent);

  let newFileContent: string;
  if (targetMatch) {
    const insertIndex = targetMatch.index;
    newFileContent =
      podContent.slice(0, insertIndex) +
      "use_modular_headers!\n\n" +
      podContent.slice(insertIndex);
  } else {
    // No target block found, append to the end as a safe fallback.
    const separator =
      podContent.endsWith("\n") || podContent.length === 0 ? "" : "\n";
    newFileContent = `${podContent}${separator}use_modular_headers!\n`;
  }

  writeFileSync(podfile, newFileContent, "utf8");

  clack.log.step(
    `Added ${chalk.cyan("use_modular_headers!")} to the iOS ${chalk.cyan(
      "Podfile",
    )} (required by the Sentry React Native SDK).`,
  );

  return true;
}

export async function addCocoaPods(projPath: string): Promise<boolean> {
  const podfile = path.join(projPath, "Podfile");

  const podContent = readFileSync(podfile, "utf8");

  if (
    /^\s*pod\s+(['"]Sentry['"]|['"]SentrySwiftUI['"])\s*$/im.test(podContent)
  ) {
    // Already have Sentry pod
    return true;
  }

  let podMatch = /^( *)pod\s+['"](\w+)['"] *$/im.exec(podContent);
  if (!podMatch) {
    // No Podfile is empty, will try to add Sentry pod after "use_frameworks!"
    const frameworkMatch = /^( *)use_frameworks![^\n]* *$/im.exec(podContent);
    if (!frameworkMatch) {
      return false;
    }
    podMatch = frameworkMatch;
  }

  const insertIndex = podMatch.index + podMatch[0].length;
  const newFileContent =
    podContent.slice(0, insertIndex) +
    "\n" +
    podMatch[1] +
    "pod 'Sentry'\n" +
    podContent.slice(insertIndex);
  writeFileSync(podfile, newFileContent, "utf8");

  clack.log.step("Sentry pod added to the project podFile.");

  await podInstall();

  return true;
}

export async function podInstall(dir = ".") {
  const installSpinner = clack.spinner();
  installSpinner.start("Running 'pod install'. This may take a few minutes...");

  let podArgs = ["repo", "update"];
  try {
    // No shell, so `dir` is only ever a working directory.
    await execFileAsync("pod", podArgs, { cwd: dir });
    podArgs = ["install", "--silent"];
    await execFileAsync("pod", podArgs, { cwd: dir });
    installSpinner.stop("Pods installed.");
    Sentry.setTag("pods-installed", true);
  } catch (e) {
    installSpinner.stop("Failed to install pods.", 2);
    Sentry.setTag("pods-installed", false);
    clack.log.error(
      `${chalk.red(
        "Encountered the following error during pods installation:",
      )}\n\n${String(e)}\n\n${chalk.dim(
        "If you think this issue is caused by the Sentry wizard, let us know here:\nhttps://github.com/getsentry/toolkit/issues",
      )}`,
    );
    // execFile sets `code` to the exit code, or to the system error code,
    // such as `ENOENT` when `pod` is not on PATH. pod's output can hold local
    // paths, so it stays on the terminal.
    const { code, signal } = e as { code?: unknown; signal?: unknown };
    reportCliError(new Error("Sentry pod install failed."), {
      tags: {
        "pod-command": `pod ${podArgs.join(" ")}`,
        "exit-code": typeof code === "number" ? String(code) : "none",
        "error-code": typeof code === "string" ? code : "none",
        signal: typeof signal === "string" ? signal : "none",
      },
    });
  }
}
