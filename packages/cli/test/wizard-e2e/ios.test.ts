/**
 * The iOS wizard on macOS: it adds the Sentry Cocoa Swift package, the
 * "Upload Debug Symbols to Sentry" build phase, and `SentrySDK.start` to a
 * SwiftUI app. The app then builds in Release with Xcode, and the build
 * phase uploads the app's dSYM to the mock Sentry API with the CLI under
 * test. A second run must change nothing. Runs only on macOS, with Xcode.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { TEST_ARGS } from "./constants.js";
import {
  checkIfIosBuilds,
  checkIfSwiftPackagesResolve,
  commitAll,
  createIsolatedTestEnv,
  getUploadedDebugFiles,
  getWizardCommand,
  installSentryShim,
  type IosBuild,
  type SentryShim,
  withEnv,
  type XcodeBuildTarget,
} from "./utils.js";

/**
 * Answers to every question the iOS wizard asks this app. It asks no
 * project or target, because the app has one of each, and no Fastlane
 * question, because it has no Fastfile.
 */
const IOS_ANSWER_FLAGS = [
  "--tracing",
  "--logs",
  "--profiling",
  "--replay",
  "--no-mcp",
] as const;

const SUCCESS = "Sentry was successfully added to your project!";

/** An object of a `project.pbxproj`, as `plutil` converts it to JSON. */
type PbxObject = { isa: string } & Record<string, unknown>;

/** `project.pbxproj` of the app, parsed by Apple's `plutil`. */
function readPbxproj(projectDir: string): {
  objects: PbxObjects;
  rootObject: string;
} {
  return JSON.parse(
    execFileSync(
      "plutil",
      [
        "-convert",
        "json",
        "-o",
        "-",
        join(projectDir, "Project.xcodeproj/project.pbxproj"),
      ],
      { encoding: "utf-8" },
    ),
  ) as { objects: PbxObjects; rootObject: string };
}

/** The objects of a `project.pbxproj`, by id. */
type PbxObjects = Record<string, PbxObject>;

/** The object with `id`; fails when there is none. */
function objectWithId(objects: PbxObjects, id: unknown): PbxObject {
  const object = objects[String(id)];
  if (!object) {
    throw new Error(`project.pbxproj has no object ${String(id)}`);
  }
  return object;
}

/** The ids in the list `value`, such as a target's `buildPhases`. */
function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

/** The ids of the objects with `isa` and, if set, `name`. */
function idsOf(objects: PbxObjects, isa: string, name?: string): string[] {
  return Object.entries(objects)
    .filter(
      ([, object]) =>
        object.isa === isa && (name === undefined || object["name"] === name),
    )
    .map(([id]) => id);
}

/**
 * Check what the wizard sets up in `project.pbxproj` and `MainApp.swift`,
 * once each: the sentry-cocoa package from 9.0.0 up to the next major,
 * linked to the `Project` target; the upload build phase with dSYMs on; and
 * `SentrySDK.start` with every option in the App's `init()`.
 */
function checkSentrySetup(projectDir: string): void {
  const { objects, rootObject } = readPbxproj(projectDir);
  const targets = idsOf(objects, "PBXNativeTarget", "Project");
  expect(targets, "Project target").toHaveLength(1);
  const target = objectWithId(objects, targets[0]);
  const phaseIds = idList(target["buildPhases"]);

  const packages = idsOf(objects, "XCRemoteSwiftPackageReference").filter(
    (id) =>
      String(objects[id]?.["repositoryURL"]).includes("getsentry/sentry-cocoa"),
  );
  expect(packages, "sentry-cocoa packages").toHaveLength(1);
  const [packageId] = packages;
  expect(objectWithId(objects, packageId)).toMatchObject({
    repositoryURL: "https://github.com/getsentry/sentry-cocoa/",
    requirement: { kind: "upToNextMajorVersion", minimumVersion: "9.0.0" },
  });
  expect(objectWithId(objects, rootObject)["packageReferences"]).toEqual([
    packageId,
  ]);

  const products = idList(target["packageProductDependencies"]).filter(
    (id) => objectWithId(objects, id)["package"] === packageId,
  );
  expect(products.map((id) => objectWithId(objects, id))).toMatchObject([
    { isa: "XCSwiftPackageProductDependency", productName: "Sentry" },
  ]);
  const frameworks = phaseIds
    .map((id) => objectWithId(objects, id))
    .filter((phase) => phase.isa === "PBXFrameworksBuildPhase");
  expect(frameworks).toHaveLength(1);
  expect(
    idList(frameworks[0]?.["files"]).filter(
      (id) => objectWithId(objects, id)["productRef"] === products[0],
    ),
    "Sentry in Frameworks",
  ).toHaveLength(1);

  const uploadPhases = idsOf(
    objects,
    "PBXShellScriptBuildPhase",
    "Upload Debug Symbols to Sentry",
  );
  expect(uploadPhases, "upload phases").toHaveLength(1);
  expect(phaseIds.filter((id) => id === uploadPhases[0])).toHaveLength(1);
  const uploadPhase = objectWithId(objects, uploadPhases[0]);
  expect(uploadPhase["inputPaths"]).toEqual([
    "${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${TARGET_NAME}",
  ]);
  expect(uploadPhase["shellScript"]).toContain(
    `export SENTRY_ORG=${TEST_ARGS.ORG_SLUG}\nexport SENTRY_PROJECT=${TEST_ARGS.PROJECT_SLUG}\n`,
  );
  expect(uploadPhase["shellScript"]).toContain(
    'debug-files upload --include-sources "$DWARF_DSYM_FOLDER_PATH"',
  );
  const configurations = idList(
    objectWithId(objects, target["buildConfigurationList"])[
      "buildConfigurations"
    ],
  );
  expect(configurations).not.toHaveLength(0);
  for (const id of configurations) {
    expect(objectWithId(objects, id)["buildSettings"]).toMatchObject({
      DEBUG_INFORMATION_FORMAT: "dwarf-with-dsym",
      ENABLE_USER_SCRIPT_SANDBOXING: "NO",
    });
  }

  const mainApp = readFileSync(
    join(projectDir, "Sources/MainApp.swift"),
    "utf-8",
  );
  expect(mainApp.match(/^import Sentry$/gm)).toHaveLength(1);
  expect(mainApp.match(/SentrySDK\.start/g)).toHaveLength(1);
  expect(mainApp).toMatch(
    /struct MainApp: App \{\n {4}init\(\) \{\n {8}SentrySDK\.start \{ options in\n/,
  );
  // The snippet ends inside `init()`, before `body`.
  const start = mainApp.slice(mainApp.indexOf("init() {"));
  const snippet = start.slice(0, start.indexOf("\n    }\n    var body"));
  expect(snippet).toContain(`options.dsn = "${TEST_ARGS.PROJECT_DSN}"`);
  expect(snippet).toContain("options.tracesSampleRate = 1.0");
  expect(snippet).toMatch(
    /#if !\(os\(watchOS\) \|\| os\(tvOS\) \|\| os\(visionOS\)\)\n\s*\/\/[^\n]*\n\s*options\.configureProfiling = \{\n\s*\$0\.sessionSampleRate = 1\.0[^\n]*\n\s*\$0\.lifecycle = \.trace\n\s*\}\n\s*#endif/,
  );
  expect(snippet).toMatch(
    /#if os\(iOS\) \|\| os\(tvOS\)\n(\s*\/\/[^\n]*\n)*\s*options\.sessionReplay\.sessionSampleRate = 0\.1\n\s*options\.sessionReplay\.onErrorSampleRate = 1\.0\n\s*#endif/,
  );
  expect(snippet).toContain("options.enableLogs = true");
}

/** The UUID of the dSYM at `dsymPath`, which is its debug ID. */
function dsymUuid(dsymPath: string): string {
  const output = execFileSync("xcrun", ["dwarfdump", "--uuid", dsymPath], {
    encoding: "utf-8",
  });
  const uuid = /^UUID: ([0-9A-F-]{36}) /m.exec(output)?.[1];
  expect(uuid, output).toBeDefined();
  return uuid ?? "";
}

describe.runIf(process.platform === "darwin")("iOS", () => {
  let projectDir: string;
  let cleanup: (() => void) | undefined;
  let target: XcodeBuildTarget;
  let wizardExitCode: number;
  let shim: SentryShim;
  let build: IosBuild | undefined;

  beforeAll(async () => {
    let tempDir: string;
    ({ projectDir: tempDir, cleanup } = createIsolatedTestEnv("ios-test-app"));
    // The wizard prints resolved paths, and macOS's temporary directory is
    // under the `/var` -> `/private/var` link.
    projectDir = realpathSync(tempDir);
    target = {
      dir: projectDir,
      project: "Project.xcodeproj",
      scheme: "Project",
    };
    // No step answers a question, so a question the wizard asks fails the run.
    wizardExitCode = await withEnv({ cwd: projectDir })
      .defineInteraction()
      .expectOutput("Created a .sentryclirc file in your project directory")
      .expectOutput('Added Sentry upload script to "Project" build phase')
      .expectOutput("Added Sentry SPM dependency to your project")
      .expectOutput("Tracing: yes (--tracing)")
      .expectOutput("Logs: yes (--logs)")
      .expectOutput("Profiling: yes (--profiling)")
      .expectOutput("Session Replay: yes (--replay)")
      .expectOutput(
        `Added Sentry initialization code snippet to ${join(projectDir, "Sources/MainApp.swift")}`,
      )
      .expectOutput("MCP server configuration: no (--no-mcp)")
      .expectOutput(SUCCESS)
      .run([...getWizardCommand("ios"), ...IOS_ANSWER_FLAGS]);
  });

  afterAll(() => {
    cleanup?.();
  });

  test("exits with exit code 0", () => {
    expect(wizardExitCode).toBe(0);
  });

  test("adds the Sentry package, upload phase, and SDK init once each", () => {
    checkSentrySetup(projectDir);
  });

  test("resolves the Sentry Swift package", async () => {
    await checkIfSwiftPackagesResolve(target);
  });

  test("builds with Xcode in Release", async () => {
    shim = installSentryShim(join(projectDir, "build/bin"));
    build = await checkIfIosBuilds(target, shim.env);
  });

  test("runs the Upload Debug Symbols to Sentry phase with the CLI under test", () => {
    expect(build?.log).toContain(
      "PhaseScriptExecution Upload\\ Debug\\ Symbols\\ to\\ Sentry",
    );
    expect(shim.calls()).toContainEqual(
      expect.stringMatching(
        /^debug-files upload --include-sources \/.*\/Release-iphonesimulator$/,
      ),
    );
    // The phase prints these when it finds no `sentry` or the upload fails;
    // neither fails the build.
    expect(build?.log).not.toContain("warning: Sentry CLI not installed");
    expect(build?.log).not.toMatch(/warning: sentry - /);
  });

  test("uploads the app's dSYM to Sentry", async () => {
    const debugId = dsymUuid(`${build?.appPath}.dSYM`);
    expect(await getUploadedDebugFiles(debugId)).toContainEqual(
      expect.stringContaining("Project"),
    );
  });

  describe("second run", () => {
    let secondExitCode: number;
    let secondStdout: string;

    beforeAll(async () => {
      commitAll(projectDir);
      const interaction = withEnv({ cwd: projectDir })
        .defineInteraction()
        .expectOutput(
          'Updated existing Sentry upload script for "Project" build phase',
        )
        .expectOutput(
          "Sentry is already initialized in your AppDelegate. Skipping adding the code snippet.",
        )
        .expectOutput(SUCCESS);
      secondExitCode = await interaction.run([
        ...getWizardCommand("ios"),
        ...IOS_ANSWER_FLAGS,
      ]);
      secondStdout = interaction.stdout;
    });

    test("exits with exit code 0", () => {
      expect(secondExitCode).toBe(0);
    });

    test("doesn't add the Sentry package again", () => {
      expect(secondStdout).not.toContain("Added Sentry SPM dependency");
    });

    test("changes no file", () => {
      expect(
        execFileSync("git", ["status", "--porcelain"], {
          cwd: projectDir,
          encoding: "utf-8",
        }),
      ).toBe("");
    });

    test("keeps one Sentry package, upload phase, and SDK init", () => {
      checkSentrySetup(projectDir);
    });
  });
});
