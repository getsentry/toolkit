import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  checkFileDoesNotExist,
  checkFileExists,
  checkIfFlutterBuilds,
  createIsolatedTestEnv,
  getWizardCommand,
  withEnv,
} from "./utils.js";
import { TEST_ARGS } from "./constants.js";

/**
 * Run the wizard in `projectDir`, answering every question with a flag:
 * stdin isn't a terminal in the harness. The outputs are the Flutter
 * wizard's own messages, in the order it prints them.
 */
async function runFlutterWizard(projectDir: string): Promise<number> {
  return await withEnv({ cwd: projectDir })
    .defineInteraction()
    .expectOutput("Sentry Flutter Wizard")
    .expectOutput("Adding Sentry to your apps pubspec.yaml file.")
    .expectOutput("sentry_flutter added to pubspec.yaml")
    .expectOutput("sentry_dart_plugin added to pubspec.yaml")
    .expectOutput("sentry plugin configuration added to pubspec.yaml")
    .expectOutput("Created a sentry.properties file in your project directory")
    .expectOutput(
      "Next, the wizard will patch your main.dart file with the SDK init and a test error snippet.",
    )
    .expectOutput(
      "Session Replay will be enabled with default settings (replaysSessionSampleRate: 0.1, replaysOnErrorSampleRate: 1).",
    )
    .expectOutput(
      "Patched main.dart with the Sentry setup and test error snippet.",
    )
    .expectOutput("Successfully installed the Sentry Flutter SDK!")
    .run([...getWizardCommand("flutter"), "--tracing", "--replay", "--no-mcp"]);
}

/** `filePath`'s content with LF line endings, so checks match either ending. */
function readLf(filePath: string): string {
  return readFileSync(filePath, "utf-8").replace(/\r\n/g, "\n");
}

/** The body of the top-level `section:` of a pubspec, up to the next one. */
function pubspecSection(pubspec: string, section: string): string {
  const match = new RegExp(
    `^${section}:[^\\n]*\\n((?:[ \\t#][^\\n]*\\n|\\n)*)`,
    "m",
  ).exec(pubspec);
  expect(match, `${section}: in pubspec.yaml`).toBeTruthy();
  return match?.[1] ?? "";
}

/** Check that every line of `filePath` ends with CRLF, not a lone CR or LF. */
function checkCrlfLineEndings(filePath: string): void {
  const content = readFileSync(filePath, "utf-8");
  expect(content, `${filePath} has CRLF`).toContain("\r\n");
  expect(content, `${filePath} has a lone CR or LF`).not.toMatch(
    /\r(?!\n)|(?<!\r)\n/,
  );
}

/** Convert every `.dart`, `.yaml` and `.gitignore` file to CRLF and commit them. */
function convertToCrlf(projectDir: string): void {
  const files = execFileSync("git", ["ls-files"], {
    cwd: projectDir,
    encoding: "utf-8",
  })
    .split("\n")
    .filter((file) => /(?:\.dart|\.yaml|(?:^|\/)\.gitignore)$/.test(file));
  for (const file of files) {
    const filePath = join(projectDir, file);
    writeFileSync(filePath, readLf(filePath).replace(/\n/g, "\r\n"));
  }
  // Commit them, so the wizard sees a clean working tree, as it would in a
  // Windows checkout.
  execFileSync(
    "git",
    [
      "-c",
      "user.email=test@test.sentry.io",
      "-c",
      "user.name=Test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "-am",
      "crlf",
    ],
    { cwd: projectDir, stdio: "pipe" },
  );
}

/**
 * Run the wizard in a copy of `testAppName`, then check the files it wrote
 * and that the app still builds for web.
 */
function describeFlutterWizard(
  testAppName: string,
  options: { applePlatforms: boolean; crlf?: boolean },
): void {
  let wizardExitCode: number;

  const { projectDir, cleanup } = createIsolatedTestEnv(testAppName);

  beforeAll(async () => {
    if (options.crlf) {
      convertToCrlf(projectDir);
    }
    wizardExitCode = await runFlutterWizard(projectDir);
  });

  afterAll(() => {
    cleanup();
  });

  test("exits with exit code 0", () => {
    expect(wizardExitCode).toBe(0);
  });

  test(`app ${options.applePlatforms ? "has" : "has no"} ios/ and macos/`, () => {
    for (const platform of ["ios", "macos"]) {
      if (options.applePlatforms) {
        checkFileExists(join(projectDir, platform));
      } else {
        checkFileDoesNotExist(join(projectDir, platform));
      }
    }
  });

  test("pubspec.yaml adds sentry_flutter and sentry_dart_plugin", () => {
    const pubspec = readLf(join(projectDir, "pubspec.yaml"));
    expect(pubspecSection(pubspec, "dependencies")).toMatch(
      /^ {2}sentry_flutter: /m,
    );
    expect(pubspecSection(pubspec, "dev_dependencies")).toMatch(
      /^ {2}sentry_dart_plugin: /m,
    );
  });

  test("pubspec.yaml configures sentry_dart_plugin", () => {
    const sentry = pubspecSection(
      readLf(join(projectDir, "pubspec.yaml")),
      "sentry",
    );
    expect(sentry).toContain(`  project: ${TEST_ARGS.PROJECT_SLUG}\n`);
    expect(sentry).toContain(`  org: ${TEST_ARGS.ORG_SLUG}\n`);
    expect(sentry).toContain("  upload_debug_symbols: true\n");
    expect(sentry).toContain("  ignore_missing: true\n");
    expect(sentry).toContain(
      "  dart_symbol_map_path: build/app/obfuscation.map.json\n",
    );
    // Source maps exist only for Flutter web. Every test app has web/, for
    // `flutter build web`.
    checkFileExists(join(projectDir, "web"));
    expect(sentry).toContain("  upload_source_maps: true\n");
  });

  test("sentry.properties has the auth token and is gitignored", () => {
    expect(readLf(join(projectDir, "sentry.properties"))).toContain(
      `auth_token=${TEST_ARGS.AUTH_TOKEN}`,
    );
    const ignored = spawnSync(
      "git",
      ["check-ignore", "-q", "sentry.properties"],
      { cwd: projectDir },
    );
    expect(ignored.status).toBe(0);
  });

  test("lib/main.dart initializes Sentry with tracing and Replay", () => {
    const main = readLf(join(projectDir, "lib/main.dart"));
    expect(main).toContain(
      "import 'package:sentry_flutter/sentry_flutter.dart';",
    );
    expect(main).toContain("Future<void> main() async {");
    expect(main).toContain("await SentryFlutter.init(");
    expect(main).toContain(`options.dsn = '${TEST_ARGS.PROJECT_DSN}';`);
    expect(main).toContain("options.tracesSampleRate = 1.0;");
    expect(main).toContain("options.replay.sessionSampleRate = 0.1;");
    expect(main).toContain("options.replay.onErrorSampleRate = 1.0;");
    expect(main).toContain(
      "appRunner: () => runApp(SentryWidget(child: const MyApp())),",
    );
  });

  test("lib/main.dart sends the sample error only in debug builds", () => {
    const main = readLf(join(projectDir, "lib/main.dart"));
    expect(main).toContain("import 'package:flutter/foundation.dart';");
    expect(main).toMatch(
      /\n {2}if \(kDebugMode\) \{\n(?: {4}\/\/[^\n]*\n)* {4}await Sentry\.captureException\(StateError\('This is a sample exception\.'\)\);\n {2}\}\n/,
    );
  });

  if (options.crlf) {
    test.each(["pubspec.yaml", ".gitignore"])(
      "%s keeps its CRLF line endings",
      (file) => {
        checkCrlfLineEndings(join(projectDir, file));
      },
    );

    // Known wizard bug: getLastImportLineLocation() inserts the new imports
    // after the CR of the last import line, before its LF, which leaves a
    // lone CR. Change this to `test` once the wizard is fixed.
    test.fails("lib/main.dart keeps its CRLF line endings", () => {
      checkCrlfLineEndings(join(projectDir, "lib/main.dart"));
    });
  }

  test("web project builds", async () => {
    await checkIfFlutterBuilds(projectDir);
  });
}

describe("Flutter", () => {
  describe("with Apple platforms", () => {
    describeFlutterWizard("flutter-test-app", { applePlatforms: true });
  });

  describe("without Apple platforms", () => {
    describeFlutterWizard("flutter-no-apple-test-app", {
      applePlatforms: false,
    });
  });

  describe("with CRLF line endings", () => {
    describeFlutterWizard("flutter-test-app", {
      applePlatforms: true,
      crlf: true,
    });
  });
});
