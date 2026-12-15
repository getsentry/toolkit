/**
 * The Apple Snapshots wizard on macOS: it links the SnapshotPreviews Swift
 * package to a SwiftUI app and its hosted XCTest target, adds a snapshot
 * test, and prints how to export and upload the snapshots. The test then runs
 * the export command the wizard printed, which renders the app's SwiftUI
 * preview on the simulator, and checks that a second run changes nothing and
 * that a run without a terminal asks for the test target when there are two.
 * Runs only on macOS, with Xcode.
 */

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { snapshotTestTemplate } from "../../src/lib/wizard/apple/snapshots/snapshot-test-file.js";
import { XcodeProject } from "../../src/lib/wizard/apple/xcode-manager.js";
import { addHostedUnitTestTarget } from "../lib/wizard/apple/snapshots/hosted-test-target-fixture.js";
import {
  checkIfSwiftPackagesResolve,
  commitAll,
  createIsolatedTestEnv,
  idList,
  idsOf,
  objectWithId,
  type PbxObjects,
  readPbxproj,
  runShellCommand,
  withEnv,
  type XcodeBuildTarget,
} from "./utils.js";

const WIZARD_COMMAND = ["wizard", "apple-snapshots"] as const;

const SUCCESS = "Apple Snapshots setup complete.";

/**
 * How long the wizard may take to list simulators: the
 * `MacOSSystemHelpers.findAvailableIPhoneSimulatorName()` timeout.
 */
const SIMCTL_TIMEOUT = 60_000;

/** The class of the snapshot test the wizard adds to `ProjectTests`. */
const SNAPSHOT_TEST_CLASS = "ProjectTestsSnapshotTest";

/** Bundle ID of the test app's `Project` target. */
const APP_BUNDLE_ID = "com.getsentry.SentryWizardSampleBlank";

/** Names of the simulators the runner's Xcode can run. */
function availableSimulatorNames(): string[] {
  const { devices } = JSON.parse(
    execFileSync(
      "xcrun",
      ["simctl", "list", "devices", "available", "--json"],
      { encoding: "utf-8" },
    ),
  ) as { devices: Record<string, { name: string }[]> };
  return Object.values(devices)
    .flat()
    .map((device) => device.name);
}

/**
 * The lines of the wizard's output, without colors (CI forces them on) and
 * the gutter clack prints.
 */
function printedLines(stdout: string): string[] {
  return stripVTControlCharacters(stdout)
    .split("\n")
    .map((line) => line.replace(/^│ {2}/, ""));
}

/**
 * The snapshot export command the wizard printed, exactly as printed: the
 * lines after its heading up to the first one that doesn't continue with a
 * trailing ` \`. Also the directory the heading says to run it from.
 */
function printedExportCommand(stdout: string): {
  dir: string;
  command: string;
} {
  const lines = printedLines(stdout);
  const fromIndex = lines.findIndex((line) =>
    / {2}From (.+), export snapshots with:$/.test(line),
  );
  expect(fromIndex, "export command heading").not.toBe(-1);
  const dir = / {2}From (.+), export snapshots with:$/.exec(
    lines[fromIndex] ?? "",
  )?.[1];
  const lastIndex = lines.findIndex(
    (line, index) => index > fromIndex && !line.endsWith(" \\"),
  );
  expect(lastIndex, "the command's last line").not.toBe(-1);
  return {
    dir: dir ?? "",
    command: lines.slice(fromIndex + 1, lastIndex + 1).join("\n"),
  };
}

/** The simulator name in the `-destination` of the printed export command. */
function destinationSimulator(command: string): string | undefined {
  return /-destination 'platform=iOS Simulator,name=([^']+)'/.exec(
    command,
  )?.[1];
}

/**
 * The names of the products of the package `packageId` that the target
 * `targetName` depends on, once for each time its Frameworks phase links it.
 */
function linkedProducts(
  objects: PbxObjects,
  targetName: string,
  packageId: string | undefined,
): string[] {
  const targets = idsOf(objects, "PBXNativeTarget", targetName);
  expect(targets, `${targetName} target`).toHaveLength(1);
  const target = objectWithId(objects, targets[0]);
  const frameworks = idList(target["buildPhases"])
    .map((id) => objectWithId(objects, id))
    .filter((phase) => phase.isa === "PBXFrameworksBuildPhase");
  expect(frameworks, `${targetName} Frameworks phases`).toHaveLength(1);
  const linkedRefs = idList(frameworks[0]?.["files"]).map(
    (id) => objectWithId(objects, id)["productRef"],
  );
  return idList(target["packageProductDependencies"])
    .filter((id) => objectWithId(objects, id)["package"] === packageId)
    .flatMap((id) => {
      const name = String(objectWithId(objects, id)["productName"]);
      return linkedRefs.filter((ref) => ref === id).map(() => name);
    });
}

/**
 * Check what the wizard sets up in `project.pbxproj` and `ProjectTests/`,
 * once each: the SnapshotPreviews package from 0.17.0 up to the next major,
 * with `SnapshottingTests` linked to `ProjectTests` and `SnapshotPreferences`
 * to `Project`, and the snapshot test in `ProjectTests`.
 */
function checkSnapshotsSetup(projectDir: string): void {
  const { objects, rootObject } = readPbxproj(projectDir);
  const packages = idsOf(objects, "XCRemoteSwiftPackageReference").filter(
    (id) =>
      String(objects[id]?.["repositoryURL"]).includes(
        "getsentry/SnapshotPreviews",
      ),
  );
  expect(packages, "SnapshotPreviews packages").toHaveLength(1);
  const [packageId] = packages;
  expect(objectWithId(objects, packageId)).toMatchObject({
    repositoryURL: "https://github.com/getsentry/SnapshotPreviews",
    requirement: { kind: "upToNextMajorVersion", minimumVersion: "0.17.0" },
  });
  expect(objectWithId(objects, rootObject)["packageReferences"]).toEqual([
    packageId,
  ]);
  expect(linkedProducts(objects, "ProjectTests", packageId)).toEqual([
    "SnapshottingTests",
  ]);
  expect(linkedProducts(objects, "Project", packageId)).toEqual([
    "SnapshotPreferences",
  ]);

  // `ProjectTests/` is the target's synchronized folder, so Xcode compiles
  // every Swift file in it into `ProjectTests`.
  expect(
    readFileSync(
      join(projectDir, `ProjectTests/${SNAPSHOT_TEST_CLASS}.swift`),
      "utf-8",
    ),
  ).toBe(snapshotTestTemplate(SNAPSHOT_TEST_CLASS));
  expect(readdirSync(join(projectDir, "ProjectTests")).sort()).toEqual([
    "ProjectTests.swift",
    `${SNAPSHOT_TEST_CLASS}.swift`,
  ]);
}

describe.runIf(process.platform === "darwin")("Apple Snapshots", () => {
  let projectDir: string;
  let cleanup: (() => void) | undefined;
  let target: XcodeBuildTarget;
  let wizardExitCode: number;
  let wizardStdout: string;

  beforeAll(async () => {
    let tempDir: string;
    ({ projectDir: tempDir, cleanup } = createIsolatedTestEnv(
      "apple-snapshots-test-app",
    ));
    // The wizard prints resolved paths, and macOS's temporary directory is
    // under the `/var` -> `/private/var` link.
    projectDir = realpathSync(tempDir);
    target = {
      dir: projectDir,
      project: "Project.xcodeproj",
      scheme: "Project",
    };
    // No step answers a question, so a question the wizard asks fails the run.
    const interaction = withEnv({ cwd: projectDir })
      .defineInteraction()
      .expectOutput(
        "Apple Snapshots setup will use https://github.com/getsentry/SnapshotPreviews 0.17.0+ and link SnapshottingTests to the hosted XCTest target and SnapshotPreferences to the selected app target.",
      )
      .expectOutput("Updated the Xcode project for SnapshotPreviews.")
      // The wizard lists simulators with `xcrun simctl` before it prints the
      // export command, which starts CoreSimulator on a fresh runner.
      .expectOutput(`From ${projectDir}, export snapshots with:`, {
        timeout: SIMCTL_TIMEOUT,
      })
      .expectOutput(
        "After SnapshotPreviews exports images, verify local upload with:",
      )
      .expectOutput(SUCCESS);
    wizardExitCode = await interaction.run(WIZARD_COMMAND);
    wizardStdout = interaction.stdout;
  });

  afterAll(() => {
    cleanup?.();
  });

  test("exits with exit code 0", () => {
    expect(wizardExitCode).toBe(0);
  });

  test("links SnapshotPreviews and adds the snapshot test once each", () => {
    checkSnapshotsSetup(projectDir);
  });

  test("resolves the SnapshotPreviews package", async () => {
    // Into Xcode's default DerivedData, which the printed command uses.
    await checkIfSwiftPackagesResolve(target, { defaultDerivedData: true });
  });

  test("the printed export command names an iPhone simulator the runner has", () => {
    const simulator = destinationSimulator(
      printedExportCommand(wizardStdout).command,
    );
    expect(simulator, "simulator of the export command").toMatch(/^iPhone\b/);
    expect(availableSimulatorNames()).toContain(simulator);
    expect(wizardStdout).not.toContain("No available iPhone simulator");
  });

  test("the printed export command exports ContentView's preview", async () => {
    const { dir, command } = printedExportCommand(wizardStdout);
    expect(dir).toBe(projectDir);
    expect(command).toContain(
      `-only-testing:ProjectTests/${SNAPSHOT_TEST_CLASS}`,
    );
    // runShellCommand fails the test unless the command exits with 0.
    await runShellCommand(dir, command, { logName: "snapshot-export.log" });
    expect(
      readdirSync(join(projectDir, "snapshot-images")).filter(
        (file) => file.endsWith(".png") && file.includes("ContentView"),
      ),
      "PNGs of ContentView's preview in snapshot-images/",
    ).not.toHaveLength(0);
  });

  test("the printed upload command uploads the export folder for the app's bundle ID", () => {
    const lines = printedLines(wizardStdout);
    const uploadIndex = lines.findIndex((line) =>
      line.endsWith(' snapshots upload "$PWD/snapshot-images" \\'),
    );
    expect(uploadIndex, "upload command").not.toBe(-1);
    expect(lines[uploadIndex + 1]).toBe(`  --app-id ${APP_BUNDLE_ID}`);
  });

  describe("second run", () => {
    let secondExitCode: number;

    beforeAll(async () => {
      commitAll(projectDir);
      secondExitCode = await withEnv({ cwd: projectDir })
        .defineInteraction()
        .expectOutput(
          "SnapshotPreviews Xcode project setup is already present.",
        )
        .expectOutput(SUCCESS)
        .run(WIZARD_COMMAND);
    });

    test("exits with exit code 0", () => {
      expect(secondExitCode).toBe(0);
    });

    test("changes no file", () => {
      expect(
        execFileSync("git", ["status", "--porcelain"], {
          cwd: projectDir,
          encoding: "utf-8",
        }),
      ).toBe("");
    });

    test("keeps one SnapshotPreviews package and snapshot test", () => {
      checkSnapshotsSetup(projectDir);
    });
  });

  describe("with two hosted test targets", () => {
    let twoTargetsDir: string;
    let twoTargetsCleanup: (() => void) | undefined;

    beforeAll(() => {
      let tempDir: string;
      ({ projectDir: tempDir, cleanup: twoTargetsCleanup } =
        createIsolatedTestEnv("apple-snapshots-test-app"));
      twoTargetsDir = realpathSync(tempDir);
      const xcodeProject = new XcodeProject(
        join(twoTargetsDir, "Project.xcodeproj/project.pbxproj"),
      );
      // A second unit-test target whose TEST_HOST is the `Project` app.
      addHostedUnitTestTarget(xcodeProject, {
        name: "ProjectSnapshotTests",
        projectObjectId: "D4E604C52D50CEEC00CAB00F",
        productsGroupId: "D4E604CE2D50CEEC00CAB00F",
      });
      xcodeProject.write();
      commitAll(twoTargetsDir);
    });

    afterAll(() => {
      twoTargetsCleanup?.();
    });

    test("stops without a terminal and asks for --hosted-test-target", async () => {
      const exitCode = await withEnv({ cwd: twoTargetsDir })
        .defineInteraction()
        .expectOutput(
          "Could not automatically select the hosted XCTest target for Project in non-interactive mode.",
        )
        .expectOutput(
          "Available hosted XCTest targets: ProjectTests, ProjectSnapshotTests.",
        )
        .expectOutput(
          "Pass --hosted-test-target <target-name> to select the target explicitly.",
        )
        .expectOutput("Apple Snapshots setup did not complete.")
        .run(WIZARD_COMMAND);
      expect(exitCode).toBe(1);
      expect(
        execFileSync("git", ["status", "--porcelain"], {
          cwd: twoTargetsDir,
          encoding: "utf-8",
        }),
      ).toBe("");
    });

    test("sets up the target --hosted-test-target names", async () => {
      const interaction = withEnv({ cwd: twoTargetsDir })
        .defineInteraction()
        .expectOutput("Updated the Xcode project for SnapshotPreviews.")
        .expectOutput(`-only-testing:ProjectTests/${SNAPSHOT_TEST_CLASS}`)
        .expectOutput(SUCCESS);
      const exitCode = await interaction.run([
        ...WIZARD_COMMAND,
        "--hosted-test-target",
        "ProjectTests",
      ]);
      expect(exitCode).toBe(0);
      const { objects } = readPbxproj(twoTargetsDir);
      const [packageId] = idsOf(objects, "XCRemoteSwiftPackageReference");
      expect(linkedProducts(objects, "ProjectTests", packageId)).toEqual([
        "SnapshottingTests",
      ]);
      expect(
        linkedProducts(objects, "ProjectSnapshotTests", packageId),
      ).toEqual([]);
    });
  });
});
