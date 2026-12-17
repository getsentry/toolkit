/**
 * Print how to export SwiftUI preview snapshots with `xcodebuild` and upload
 * them with `sentry snapshots upload`, or the project's Fastlane lane when it
 * has one.
 *
 * The wizard runs through `sentry`, whose `snapshots upload` is built in, so
 * there is no CLI to check or install here: the upload runs later from the
 * user's terminal or CI.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { sentry } from "../../../app-identity.js";
import { clack } from "../../utils/clack/prompts.js";
import { debug } from "../../utils/debug.js";
import { fastFile } from "../fastlane.js";
import { MacOSSystemHelpers } from "../macos-system-helper.js";

/**
 * The simulator the export command names when none could be detected: the
 * one the Apple Snapshots docs use.
 */
const DEFAULT_SIMULATOR_NAME = "iPhone 17 Pro";

type SnapshotSimulator = {
  name: string;
  /** False when `name` is the default because no iPhone simulator was found. */
  detected: boolean;
};

type SnapshotVerificationGuidance = {
  appId?: string | undefined;
  hostedTestTargetName: string;
  projectDir: string;
  projectPath: string;
  schemeName?: string | undefined;
  snapshotTestClassName: string;
};

/** Print the snapshot export and upload commands for the project. */
export function printSnapshotsUploadSetup({
  projectDir,
  verificationGuidance,
}: {
  projectDir: string;
  verificationGuidance: SnapshotVerificationGuidance;
}): void {
  printSnapshotsUploadGuidance({
    fastlaneGuidance: getSnapshotFastlaneGuidance(projectDir),
    simulator: resolveSnapshotSimulator(),
    verificationGuidance,
  });
}

/**
 * An available iPhone simulator on the newest iOS runtime when the wizard runs
 * on macOS, or the default.
 */
function resolveSnapshotSimulator(): SnapshotSimulator {
  const name =
    process.platform === "darwin"
      ? MacOSSystemHelpers.findAvailableIPhoneSimulatorName()
      : undefined;
  return name
    ? { name, detected: true }
    : { name: DEFAULT_SIMULATOR_NAME, detected: false };
}

export function getSnapshotFastlaneGuidance(projectDir: string) {
  const fastfilePath = fastFile(projectDir) ?? undefined;
  if (!fastfilePath) {
    return {
      hasUploadLane: false,
      hasSentryUploadAction: false,
    };
  }

  let contents: string;
  try {
    contents = readFileSync(fastfilePath, "utf8");
  } catch (error) {
    // An unreadable Fastfile only means no Fastlane guidance; say so and go on.
    debug(error);
    clack.log.warn(
      `Could not read the Fastfile at ${fastfilePath}. Skipping Fastlane snapshots upload detection.`,
    );
    return {
      hasUploadLane: false,
      hasSentryUploadAction: false,
    };
  }

  return {
    fastfilePath,
    hasUploadLane: /lane\s+:upload_sentry_snapshots\b/.test(contents),
    hasSentryUploadAction: /\bsentry_upload_snapshots\s*\(/.test(contents),
  };
}

function printSnapshotsUploadGuidance({
  fastlaneGuidance,
  simulator,
  verificationGuidance,
}: {
  fastlaneGuidance: ReturnType<typeof getSnapshotFastlaneGuidance>;
  simulator: SnapshotSimulator;
  verificationGuidance: SnapshotVerificationGuidance;
}): void {
  if (fastlaneGuidance.fastfilePath && fastlaneGuidance.hasUploadLane) {
    clack.log.info(
      [
        "Detected existing Fastlane snapshots upload support.",
        buildSnapshotExportCommand(verificationGuidance, simulator),
        "Then verify upload with:",
        'bundle exec fastlane ios upload_sentry_snapshots path: "$PWD/snapshot-images"',
      ].join("\n"),
    );
    return;
  }

  if (fastlaneGuidance.fastfilePath && fastlaneGuidance.hasSentryUploadAction) {
    clack.log.info(
      [
        "Detected a Fastlane lane that calls sentry_upload_snapshots.",
        "After exporting snapshots, run that existing lane with your snapshot image path.",
        "If you are unsure which lane to use, fall back to the upload command below.",
      ].join("\n"),
    );
  }

  clack.log.info(
    [
      buildSnapshotExportCommand(verificationGuidance, simulator),
      "",
      "After SnapshotPreviews exports images, verify local upload with:",
      // `sentry` reads the org and project from SENTRY_ORG and SENTRY_PROJECT,
      // or from .sentryclirc; `snapshots upload` has no flags for them.
      "SENTRY_ORG=your-org SENTRY_PROJECT=your-ios-project \\",
      sentry`snapshots upload "$PWD/snapshot-images" \\`,
      verificationGuidance.appId
        ? `  --app-id ${verificationGuidance.appId}`
        : "  --app-id YOUR_APP_BUNDLE_ID # replace with your app bundle identifier",
      "",
      `Auth comes from \`${sentry`auth login`}\`, SENTRY_AUTH_TOKEN, or a .sentryclirc file. In CI, set SENTRY_AUTH_TOKEN, SENTRY_ORG, and SENTRY_PROJECT, and SENTRY_URL for self-hosted Sentry. CI workflow setup is documented at https://docs.sentry.io/platforms/apple/snapshots/#step-3-integrate-into-ci; this wizard does not write workflow files.`,
    ].join("\n"),
  );
}

/**
 * The heading and the `xcodebuild test` command that exports the snapshots,
 * and a hint to replace the simulator when it is the default. The command has
 * no pipe, so its exit code is xcodebuild's and a failing test fails it.
 */
function buildSnapshotExportCommand(
  guidance: SnapshotVerificationGuidance,
  simulator: SnapshotSimulator,
): string {
  const lines = [
    `From ${quoteShell(guidance.projectDir)}, export snapshots with:`,
    'TEST_RUNNER_SNAPSHOTS_EXPORT_DIR="$PWD/snapshot-images" \\',
    "xcodebuild test -quiet \\",
    `  -project ${quoteShell(
      path.relative(guidance.projectDir, guidance.projectPath) ||
        guidance.projectPath,
    )} \\`,
    `  -scheme ${
      guidance.schemeName ? quoteShell(guidance.schemeName) : "<scheme>"
    } \\`,
    `  -destination ${quoteShell(
      `platform=iOS Simulator,name=${simulator.name}`,
    )} \\`,
    `  -only-testing:${quoteShell(
      `${guidance.hostedTestTargetName}/${guidance.snapshotTestClassName}`,
    )} \\`,
    "  CODE_SIGNING_ALLOWED=NO",
  ];
  if (!simulator.detected) {
    lines.push(
      "",
      `No available iPhone simulator was detected, so the command uses ${simulator.name}. Replace it with a simulator name from \`xcrun simctl list devices available\`.`,
    );
  }
  return lines.join("\n");
}

function quoteShell(value: string): string {
  return /^[A-Za-z0-9_./:-]+$/.test(value)
    ? value
    : `'${value.replace(/'/g, "'\\''")}'`;
}
