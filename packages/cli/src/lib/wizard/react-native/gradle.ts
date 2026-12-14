/**
 * Add the Sentry Gradle plugin to a React Native Android app's
 * `build.gradle`.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { reportCliError } from "../../error-reporting.js";
import { debug } from "../utils/debug.js";
import { clack } from "../utils/clack/prompts.js";

const applyFrom = `apply from: new File(["node", "--print", "require.resolve('@sentry/react-native/package.json')"].execute().text.trim(), "../sentry.gradle")`;

export function doesAppBuildGradleIncludeRNSentryGradlePlugin(
  content: string,
): boolean {
  return content.includes("sentry.gradle");
}

export function addRNSentryGradlePlugin(content: string): string {
  return content.replace(/^android {/m, (match) => `${applyFrom}\n${match}`);
}

/** The outcome of {@link writeAppBuildGradle}. */
export type WriteAppBuildGradleResult = "written" | "unchanged" | "failed";

export function writeAppBuildGradle(
  path: string,
  newContent: string,
): WriteAppBuildGradleResult {
  try {
    const currentContent = readFileSync(path, "utf-8");
    if (newContent === currentContent) {
      clack.log.info(`No changes to ${path}.`);
      return "unchanged";
    }

    writeFileSync(path, newContent, "utf-8");
    return "written";
  } catch (error) {
    clack.log.error(`Error while writing ${path}`);
    debug(error);
    reportCliError(new Error("Error while writing app/build.gradle"), {
      tags: {
        "error-code": String(
          (error as NodeJS.ErrnoException).code ?? "unknown",
        ),
      },
    });
    return "failed";
  }
}
