import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  checkFileContents,
  checkIfAndroidBuilds,
  commitAll,
  createIsolatedTestEnv,
  getWizardCommand,
  KEYS,
  withEnv,
} from "./utils.js";
import { TEST_ARGS } from "./constants.js";

/** Time for the wizard's own `./gradlew` run, which downloads Gradle and the plugins on a cold cache. */
const GRADLE_CHECK_TIMEOUT = 600_000;

describe("Android", () => {
  let wizardExitCode: number;
  let rerunExitCode: number;
  /** The files the wizard edits, as the first run left them. */
  const firstRunFiles: Record<string, string> = {};

  const { projectDir, cleanup } = createIsolatedTestEnv("android-test-app");
  const buildFile = `${projectDir}/app/build.gradle.kts`;
  const manifestFile = `${projectDir}/app/src/main/AndroidManifest.xml`;
  const activityFile = `${projectDir}/app/src/main/java/com/example/androidtestapp/MainActivity.kt`;

  beforeAll(async () => {
    wizardExitCode = await withEnv({ cwd: projectDir })
      .defineInteraction()
      .whenAsked("to track the performance of your application?")
      .respondWith(KEYS.ENTER) // Yes
      .whenAsked("to send your application logs to Sentry?")
      .respondWith(KEYS.ENTER) // Yes
      .whenAsked("to track application performance in detail?")
      .respondWith(KEYS.ENTER) // Yes
      .expectOutput("Session Replay: yes (--replay)")
      .expectOutput(
        "Session Replay will be enabled with default settings (session-sample-rate: 0.1, on-error-sample-rate: 1.0).",
      )
      .expectOutput(
        "Adding Sentry Gradle plugin to your app's build.gradle file.",
      )
      .expectOutput("Sentry Gradle plugin added to the project", {
        timeout: GRADLE_CHECK_TIMEOUT,
      })
      .expectOutput(
        "Updated AndroidManifest.xml with the Sentry SDK configuration.",
      )
      .expectOutput("Patched Main Activity with the Sentry test error snippet.")
      .expectOutput("Created sentry.properties.")
      .expectOutput("MCP server configuration: no (--no-mcp)")
      .expectOutput("Successfully installed the Sentry Android SDK!")
      .run([...getWizardCommand("android"), "--replay", "--no-mcp"]);

    for (const file of [buildFile, manifestFile, activityFile]) {
      firstRunFiles[file] = readFileSync(file, "utf-8");
    }
  });

  afterAll(() => {
    cleanup();
  });

  test("exits with exit code 0", () => {
    expect(wizardExitCode).toBe(0);
  });

  test("app/build.gradle.kts applies the Sentry Gradle plugin", () => {
    checkFileContents(buildFile, [
      'id("io.sentry.android.gradle") version "',
      `org.set("${TEST_ARGS.ORG_SLUG}")`,
      `projectName.set("${TEST_ARGS.PROJECT_SLUG}")`,
      "includeSourceContext.set(true)",
    ]);
  });

  test("AndroidManifest.xml configures the DSN, tracing and Session Replay", () => {
    checkFileContents(manifestFile, [
      `<meta-data android:name="io.sentry.dsn" android:value="${TEST_ARGS.PROJECT_DSN}" />`,
      '<meta-data android:name="io.sentry.traces.sample-rate" android:value="1.0" />',
      '<meta-data android:name="io.sentry.traces.user-interaction.enable" android:value="true" />',
      '<meta-data android:name="io.sentry.session-replay.session-sample-rate" android:value="0.1" />',
      '<meta-data android:name="io.sentry.session-replay.on-error-sample-rate" android:value="1.0" />',
    ]);
  });

  test("MainActivity.kt sends a test error", () => {
    checkFileContents(activityFile, [
      "import io.sentry.Sentry",
      'throw Exception("This app uses Sentry! :)")',
      "Sentry.captureException(e)",
    ]);
  });

  test("sentry.properties has the auth token and is gitignored", () => {
    checkFileContents(
      `${projectDir}/sentry.properties`,
      `auth.token=${TEST_ARGS.AUTH_TOKEN}`,
    );
    const ignored = spawnSync(
      "git",
      ["check-ignore", "-q", "sentry.properties"],
      { cwd: projectDir },
    );
    expect(ignored.status).toBe(0);
  });

  test("debug build succeeds", async () => {
    await checkIfAndroidBuilds(projectDir);
  });

  describe("second run on the same project", () => {
    beforeAll(async () => {
      // A clean working tree, as after committing the first run's changes,
      // so the wizard doesn't ask whether to continue with uncommitted files.
      commitAll(projectDir);
      rerunExitCode = await withEnv({ cwd: projectDir })
        .defineInteraction()
        .expectOutput("Sentry Gradle plugin is already added to the project.")
        .expectOutput("Sentry SDK is already configured.")
        .expectOutput(
          "Main Activity is already patched with test error snippet.",
        )
        .expectOutput(
          "sentry.properties already has auth token. Will not add one.",
        )
        .expectOutput("Successfully installed the Sentry Android SDK!")
        // The wizard asks the Tracing, Logs and Profiling questions again
        // even though the manifest already has its options, so flags answer
        // them; it must ask nothing else.
        .run([
          ...getWizardCommand("android"),
          "--tracing",
          "--logs",
          "--profiling",
          "--replay",
          "--no-mcp",
        ]);
    });

    test("exits with exit code 0", () => {
      expect(rerunExitCode).toBe(0);
    });

    test("leaves the Gradle plugin, manifest and main activity unchanged", () => {
      for (const [file, contents] of Object.entries(firstRunFiles)) {
        expect(readFileSync(file, "utf-8"), file).toBe(contents);
      }
    });

    test("doesn't duplicate the auth token in sentry.properties", () => {
      const properties = readFileSync(
        `${projectDir}/sentry.properties`,
        "utf-8",
      );
      expect(properties.match(/^auth\.token=/gm)).toHaveLength(1);
    });
  });
});
