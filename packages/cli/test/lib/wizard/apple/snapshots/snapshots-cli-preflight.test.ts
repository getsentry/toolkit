// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as fs from "node:fs";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execFileSync: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("node:child_process", async () => ({
  ...(await vi.importActual("node:child_process")),
  execFileSync: mocks.execFileSync,
}));

vi.mock("@clack/prompts", () => ({
  log: {
    info: mocks.info,
    success: mocks.success,
    warn: mocks.warn,
  },
}));

import {
  getSnapshotFastlaneGuidance,
  printSnapshotsUploadSetup,
} from "../../../../../src/lib/wizard/apple/snapshots/snapshots-cli-preflight.js";

function getVerificationGuidance(projectDir: string) {
  return {
    appId: "com.getsentry.App",
    hostedTestTargetName: "AppTests",
    projectDir,
    projectPath: path.join(projectDir, "App.xcodeproj"),
    schemeName: "App",
    snapshotTestClassName: "AppTestsSnapshotTest",
  };
}

/**
 * `xcrun simctl list devices available --json` output with an older iOS
 * runtime listed first, and runtimes for other platforms.
 */
const SIMCTL_DEVICES = JSON.stringify({
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-18-6": [
      { name: "iPhone 16 Pro", isAvailable: true, udid: "A" },
    ],
    "com.apple.CoreSimulator.SimRuntime.watchOS-26-0": [
      { name: "Apple Watch Ultra 3 (49mm)", isAvailable: true, udid: "B" },
    ],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
      { name: "iPad Pro 13-inch (M5)", isAvailable: true, udid: "C" },
      { name: "iPhone Air", isAvailable: true, udid: "D" },
      { name: "iPhone 17", isAvailable: true, udid: "E" },
    ],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-0-1": [
      { name: "iPad mini (A17 Pro)", isAvailable: true, udid: "F" },
    ],
  },
});

const SIMULATOR_HINT =
  "No available iPhone simulator was detected, so the command uses iPhone 17 Pro. Replace it with a simulator name from `xcrun simctl list devices available`.";

/** The export command the wizard printed, from `xcodebuild` to its last line. */
function printedExportCommand(): string {
  const output = mocks.info.mock.calls
    .map(([message]) => String(message))
    .find((message) => message.includes("xcodebuild test"));
  const lines = (output ?? "").split("\n");
  const start = lines.findIndex((line) => line.includes("xcodebuild test"));
  const end = lines.findIndex(
    (line, index) => index >= start && !line.endsWith(" \\"),
  );
  return lines.slice(start - 1, end + 1).join("\n");
}

describe("snapshots CLI preflight", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.execFileSync.mockImplementation(() => {
      throw new Error("xcrun: unexpected call");
    });
  });

  afterEach(() => {
    if (platform) {
      Object.defineProperty(process, "platform", platform);
    }
  });

  function onMacOS(simctlOutput: string | Error): void {
    Object.defineProperty(process, "platform", { value: "darwin" });
    mocks.execFileSync.mockImplementation((file: string, args: string[]) => {
      if (
        file !== "xcrun" ||
        args.join(" ") !== "simctl list devices available --json"
      ) {
        throw new Error(`unexpected command: ${file} ${args.join(" ")}`);
      }
      if (simctlOutput instanceof Error) {
        throw simctlOutput;
      }
      return simctlOutput;
    });
  }

  function printSetup(): void {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-cli-"));
    printSnapshotsUploadSetup({
      projectDir,
      verificationGuidance: getVerificationGuidance(projectDir),
    });
  }

  it("prints an export command whose exit code is xcodebuild's", () => {
    onMacOS(SIMCTL_DEVICES);

    printSetup();

    expect(printedExportCommand()).toBe(
      [
        'TEST_RUNNER_SNAPSHOTS_EXPORT_DIR="$PWD/snapshot-images" \\',
        "xcodebuild test -quiet \\",
        "  -project App.xcodeproj \\",
        "  -scheme App \\",
        "  -destination 'platform=iOS Simulator,name=iPhone Air' \\",
        "  -only-testing:AppTests/AppTestsSnapshotTest \\",
        "  CODE_SIGNING_ALLOWED=NO",
      ].join("\n"),
    );
    expect(mocks.info).not.toHaveBeenCalledWith(
      expect.stringContaining("xcpretty"),
    );
  });

  it("names the first iPhone of the newest iOS runtime that has one", () => {
    onMacOS(SIMCTL_DEVICES);

    printSetup();

    expect(mocks.execFileSync).toHaveBeenCalledWith(
      "xcrun",
      ["simctl", "list", "devices", "available", "--json"],
      expect.anything(),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining(
        "-destination 'platform=iOS Simulator,name=iPhone Air' \\",
      ),
    );
    expect(mocks.info).not.toHaveBeenCalledWith(
      expect.stringContaining("No available iPhone simulator"),
    );
  });

  it("compares iOS runtime versions numerically", () => {
    onMacOS(
      JSON.stringify({
        devices: {
          "com.apple.CoreSimulator.SimRuntime.iOS-18-10": [
            { name: "iPhone 16e", isAvailable: true },
          ],
          "com.apple.CoreSimulator.SimRuntime.iOS-18-9": [
            { name: "iPhone 16", isAvailable: true },
          ],
          "com.apple.CoreSimulator.SimRuntime.iOS-9-0": [
            { name: "iPhone 6s", isAvailable: true },
          ],
        },
      }),
    );

    printSetup();

    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("name=iPhone 16e'"),
    );
  });

  it("skips unavailable iPhones and names that -destination can't hold", () => {
    onMacOS(
      JSON.stringify({
        devices: {
          "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
            { name: "iPhone 17 Pro", isAvailable: false },
            { name: "iPhone, renamed", isAvailable: true },
          ],
          "com.apple.CoreSimulator.SimRuntime.iOS-18-6": [
            { name: "iPhone 16 Pro", isAvailable: true },
          ],
        },
      }),
    );

    printSetup();

    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("name=iPhone 16 Pro'"),
    );
  });

  it.each([
    ["xcrun fails", new Error("xcrun: error: unable to find utility simctl")],
    [
      "simctl lists no iPhone",
      JSON.stringify({
        devices: {
          "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
            { name: "iPad Air 11-inch (M3)", isAvailable: true },
          ],
        },
      }),
    ],
    ["simctl prints no JSON", "No devices"],
    ["simctl prints unexpected JSON", JSON.stringify({ devices: [] })],
  ])("falls back to iPhone 17 Pro with a hint when %s", (_, simctlOutput) => {
    onMacOS(simctlOutput);

    printSetup();

    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining(
        "  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' \\",
      ),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining(`CODE_SIGNING_ALLOWED=NO\n\n${SIMULATOR_HINT}`),
    );
  });

  it("falls back with a hint without running xcrun off macOS", () => {
    Object.defineProperty(process, "platform", { value: "linux" });

    printSetup();

    expect(mocks.execFileSync).not.toHaveBeenCalled();
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("name=iPhone 17 Pro'"),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining(SIMULATOR_HINT),
    );
  });

  it("prefers existing Fastlane guidance", () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-cli-"));
    const fastlaneDir = path.join(projectDir, "fastlane");
    fs.mkdirSync(fastlaneDir);
    fs.writeFileSync(
      path.join(fastlaneDir, "Fastfile"),
      "platform :ios do\n  lane :upload_sentry_snapshots do |options|\n    sentry_upload_snapshots(path: options[:path])\n  end\nend\n",
    );

    printSnapshotsUploadSetup({
      projectDir,
      verificationGuidance: getVerificationGuidance(projectDir),
    });

    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("xcodebuild test"),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("-project App.xcodeproj"),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("-scheme App"),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("-only-testing:AppTests/AppTestsSnapshotTest"),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining(
        "bundle exec fastlane ios upload_sentry_snapshots",
      ),
    );
  });

  it("prints xcodebuild export and sentry snapshots upload guidance", () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-cli-"));

    printSnapshotsUploadSetup({
      projectDir,
      verificationGuidance: getVerificationGuidance(projectDir),
    });

    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("TEST_RUNNER_SNAPSHOTS_EXPORT_DIR"),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("-only-testing:AppTests/AppTestsSnapshotTest"),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("sentry snapshots upload"),
    );
    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("--app-id com.getsentry.App"),
    );
    expect(mocks.info).not.toHaveBeenCalledWith(
      expect.stringContaining("sentry-cli"),
    );
  });

  it("uses the provided snapshot test class name in xcodebuild guidance", () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-cli-"));

    printSnapshotsUploadSetup({
      projectDir,
      verificationGuidance: {
        ...getVerificationGuidance(projectDir),
        snapshotTestClassName: "CustomSnapshots",
      },
    });

    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("-only-testing:AppTests/CustomSnapshots"),
    );
    expect(mocks.info).not.toHaveBeenCalledWith(
      expect.stringContaining("-only-testing:AppTests/AppTestsSnapshotTest"),
    );
  });

  it("uses a scheme placeholder when no verification scheme was detected", () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-cli-"));

    printSnapshotsUploadSetup({
      projectDir,
      verificationGuidance: {
        ...getVerificationGuidance(projectDir),
        schemeName: undefined,
      },
    });

    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("-scheme <scheme>"),
    );
    expect(mocks.info).not.toHaveBeenCalledWith(
      expect.stringContaining("-scheme '<scheme>'"),
    );
  });

  it("uses an explicit app id placeholder when the bundle identifier is unavailable", () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapshot-cli-"));
    const verificationGuidance = {
      ...getVerificationGuidance(projectDir),
      appId: undefined,
    };

    printSnapshotsUploadSetup({
      projectDir,
      verificationGuidance,
    });

    expect(mocks.info).toHaveBeenCalledWith(
      expect.stringContaining("--app-id YOUR_APP_BUNDLE_ID"),
    );
    expect(mocks.info).not.toHaveBeenCalledWith(
      expect.stringContaining("com.example.MyApp"),
    );
    expect(mocks.info).not.toHaveBeenCalledWith(
      expect.stringContaining("<your-app-bundle-id>"),
    );
  });

  it("detects existing Fastlane snapshots upload support", () => {
    const projectDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "snapshot-fastlane-"),
    );
    const fastlaneDir = path.join(projectDir, "fastlane");
    fs.mkdirSync(fastlaneDir);
    fs.writeFileSync(
      path.join(fastlaneDir, "Fastfile"),
      'lane :upload_sentry_snapshots do\n  sentry_upload_snapshots(path: "snapshot-images")\nend\n',
    );

    expect(getSnapshotFastlaneGuidance(projectDir)).toEqual({
      fastfilePath: path.join(fastlaneDir, "Fastfile"),
      hasUploadLane: true,
      hasSentryUploadAction: true,
    });
  });
});
