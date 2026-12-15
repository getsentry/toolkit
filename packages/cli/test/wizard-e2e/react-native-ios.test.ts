/**
 * The React Native wizard on macOS: it runs `pod install`, and the app then
 * builds with Xcode in Release, running the two build phases the wizard
 * edits. `react-native.test.ts` checks the files the wizard writes, on Linux,
 * where neither can run. Runs only on macOS, with Xcode and CocoaPods.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  checkFileExists,
  checkIfIosBuilds,
  createIsolatedTestEnv,
  getWizardCommand,
  type IosBuild,
  KEYS,
  REACT_NATIVE_ANSWER_FLAGS,
  withEnv,
} from "./utils.js";

/**
 * Time for the wizard's `pod repo update` and `pod install`, which download
 * React Native's prebuilt pods. With the npm install, the wizard run stays
 * within the suite's 15-minute hook timeout.
 */
const POD_INSTALL_TIMEOUT = 600_000;

describe.runIf(process.platform === "darwin")("React Native on iOS", () => {
  let wizardExitCode: number;
  let projectDir: string;
  let cleanup: (() => void) | undefined;
  let build: IosBuild | undefined;

  beforeAll(async () => {
    ({ projectDir, cleanup } = createIsolatedTestEnv("react-native-test-app"));
    wizardExitCode = await withEnv({ cwd: projectDir })
      .defineInteraction()
      .whenAsked("Please select your package manager.")
      .respondWith(KEYS.ENTER) // npm
      .expectOutput("Installed @sentry/react-native", {
        timeout: 300_000, // installs the whole app, which can take a while in CI
      })
      // The spinner drops the trailing period of "Pods installed.".
      .expectOutput("Pods installed", { timeout: POD_INSTALL_TIMEOUT })
      .expectOutput("Sentry is set up!", { timeout: 60_000 })
      .run([
        ...getWizardCommand("react-native"),
        ...REACT_NATIVE_ANSWER_FLAGS,
        "--pod-install",
      ]);
  });

  afterAll(() => {
    cleanup?.();
  });

  test("exits with exit code 0", () => {
    expect(wizardExitCode).toBe(0);
  });

  test("pod install adds RNSentry to Podfile.lock", () => {
    const podfileLock = join(projectDir, "ios/Podfile.lock");
    checkFileExists(podfileLock);
    expect(readFileSync(podfileLock, "utf-8")).toContain("RNSentry");
  });

  test("builds with Xcode in Release", async () => {
    build = await checkIfIosBuilds(
      {
        dir: join(projectDir, "ios"),
        workspace: "ReactNativeTestApp.xcworkspace",
        scheme: "ReactNativeTestApp",
      },
      { SENTRY_DISABLE_AUTO_UPLOAD: "true" },
    );
  });

  // The SDK's scripts print these lines when SENTRY_DISABLE_AUTO_UPLOAD is
  // set. `set -x` also prints each `echo` command, with a leading `+`, so
  // match whole lines.
  test("runs the bundle phase through sentry-xcode.sh", () => {
    expect(build?.log).toMatch(
      /^SENTRY_DISABLE_AUTO_UPLOAD=true, skipping sourcemaps upload$/m,
    );
  });

  test("runs the Upload Debug Symbols to Sentry phase", () => {
    expect(build?.log).toMatch(
      /^SENTRY_DISABLE_AUTO_UPLOAD=true, skipping debug files upload$/m,
    );
  });

  test("bundles main.jsbundle with a Sentry debug ID", () => {
    // Release bundles are Hermes bytecode. Its string table keeps the
    // `sentry-dbid-<debug ID>` literal of the snippet that the Sentry Metro
    // serializer adds to the bundle.
    const bundle = readFileSync(
      join(build?.appPath ?? "", "main.jsbundle"),
    ).toString("latin1");
    expect(bundle).toMatch(/sentry-dbid-[0-9a-f-]{36}/);
  });
});
