/**
 * Read macOS developer state the Apple wizards need: the developer directory,
 * SDK roots, and build settings the Xcode project manager resolves group paths
 * against, and the iOS simulators that can run tests.
 */

import { execFileSync, execSync } from "node:child_process";
import {
  array,
  boolean,
  looseObject,
  optional,
  record,
  safeParse,
  string,
} from "valibot";
import { debug } from "../utils/debug.js";

/** The part of `xcrun simctl list devices available --json` read here. */
const SimctlDevicesSchema = looseObject({
  devices: record(
    string(),
    array(
      looseObject({
        name: string(),
        isAvailable: optional(boolean()),
      }),
    ),
  ),
});

const IOS_RUNTIME_PREFIX = "com.apple.CoreSimulator.SimRuntime.iOS-";

/**
 * Version numbers of an iOS simulator runtime identifier, such as `[26, 0]`
 * for `com.apple.CoreSimulator.SimRuntime.iOS-26-0`, or undefined for any
 * other runtime (watchOS, tvOS, visionOS).
 */
function iosRuntimeVersion(runtime: string): number[] | undefined {
  if (!runtime.startsWith(IOS_RUNTIME_PREFIX)) {
    return;
  }
  const parts = runtime.slice(IOS_RUNTIME_PREFIX.length).split("-");
  return parts.every((part) => /^\d+$/.test(part))
    ? parts.map(Number)
    : undefined;
}

/** Compare two version number lists, such as `[18, 10]` and `[18, 9]`. */
function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

/**
 * The first available iPhone of the newest iOS runtime in the output of
 * `xcrun simctl list devices available --json`, or undefined when it lists
 * none. A name with a comma is skipped: `-destination` splits on commas.
 * Throws when the output is not JSON.
 */
function newestIPhoneSimulatorName(simctlJson: string): string | undefined {
  const result = safeParse(SimctlDevicesSchema, JSON.parse(simctlJson));
  if (!result.success) {
    return;
  }
  let newest: { version: number[]; name: string } | undefined;
  for (const [runtime, devices] of Object.entries(result.output.devices)) {
    const version = iosRuntimeVersion(runtime);
    const iPhone = devices.find(
      (device) =>
        device.isAvailable !== false &&
        /^iPhone\b/.test(device.name) &&
        !device.name.includes(","),
    );
    if (
      version &&
      iPhone &&
      (!newest || compareVersions(version, newest.version) > 0)
    ) {
      newest = { version, name: iPhone.name };
    }
  }
  return newest?.name;
}

export class MacOSSystemHelpers {
  static findSDKRootDirectoryPath(): string | undefined {
    try {
      // Some Candidates:
      // - /Applications/Xcode-16.3.0.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk
      // - /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
      const sdkPath = execSync("xcrun --show-sdk-path", {
        encoding: "utf8",
      }).trim();
      return sdkPath;
    } catch (error) {
      debug(`Failed to find SDK root directory path: ${error as string}`);
      return undefined;
    }
  }

  static findDeveloperDirectoryPath(): string | undefined {
    try {
      // Some Candidates:
      // - /Applications/Xcode.app/Contents/Developer
      // - /Applications/Xcode-16.3.0.app/Contents/Developer
      const developerPath = execSync("xcode-select --print-path", {
        encoding: "utf8",
      }).trim();
      return developerPath;
    } catch (error) {
      debug(`Failed to find developer directory path: ${error as string}`);
      return undefined;
    }
  }

  static readXcodeBuildSettings(
    projectPath: string,
  ): Record<string, string> | undefined {
    try {
      // execFileSync passes the path as one argument with no shell, so a
      // project directory name can't run commands. It throws on a timeout
      // or a non-zero exit code.
      const output = execFileSync(
        "xcodebuild",
        ["-project", projectPath, "-showBuildSettings"],
        { encoding: "utf8" },
      ).trim();
      // --- Example Output: ---
      // Command line invocation:
      // /Applications/Xcode-16.3.0.app/Contents/Developer/usr/bin/xcodebuild -project ./fixtures/test-applications/apple/project-with-synchronized-folders/Project.xcodeproj -showBuildSettings
      //
      // Build settings for action build and target Project:
      //     ACTION = build
      //     ALLOW_BUILD_REQUEST_OVERRIDES = NO
      //     ALLOW_TARGET_PLATFORM_SPECIALIZATION = YES
      //     ALTERNATE_GROUP = staff
      //     ...
      const lines = output.split("\n");
      const settings: Record<string, string> = {};
      for (const line of lines) {
        const match = line.match(/^\s*(\w+)\s+=\s+(.*)$/);
        if (match?.[1] !== undefined && match[2] !== undefined) {
          settings[match[1]] = match[2];
        }
      }

      return settings;
    } catch (error) {
      debug(`Failed to read Xcode build settings: ${error as string}`);
      return undefined;
    }
  }

  /**
   * Name of an available iPhone simulator on the newest iOS runtime, from
   * `xcrun simctl`, or undefined when there is none or `xcrun` fails. The
   * first `simctl` call starts CoreSimulator, which can take a while.
   */
  static findAvailableIPhoneSimulatorName(): string | undefined {
    try {
      const output = execFileSync(
        "xcrun",
        ["simctl", "list", "devices", "available", "--json"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 60_000,
        },
      );
      return newestIPhoneSimulatorName(output);
    } catch (error) {
      debug(`Failed to list iOS simulators: ${String(error)}`);
      return;
    }
  }
}
