import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canBypassFilePermissions } from "../../../helpers.js";
import { runAndroidWizard } from "../../../../src/lib/wizard/android/android-wizard.js";
import { reportCliError } from "../../../../src/lib/error-reporting.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";
import { WizardExitError } from "../../../../src/lib/errors.js";
import { execute } from "../../../../src/lib/wizard/utils/bash.js";
import { fetchSdkVersion } from "../../../../src/lib/release-registry.js";
import {
  addSentryCliConfig,
  getOrAskForProjectData,
} from "../../../../src/lib/wizard/utils/clack/index.js";
import {
  answerFlagQuestion,
  setWizardAnswers,
} from "../../../../src/lib/wizard/utils/answers.js";
import { terminal } from "../../../../src/lib/wizard/utils/clack/prompts.js";
import {
  DUMMY_AUTH_TOKEN,
  type WizardProjectData,
} from "../../../../src/lib/wizard/utils/project-data.js";
import type { WizardOptions } from "../../../../src/lib/wizard/utils/types.js";
import { DEFAULT_REPLAY_SAMPLE_RATES } from "../../../../src/lib/wizard/utils/replay-sample-rates.js";

vi.mock("../../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/bash.js", () => ({
  execute: vi.fn(),
}));
vi.mock("../../../../src/lib/release-registry.js", () => ({
  fetchSdkVersion: vi.fn().mockResolvedValue("5.0.0"),
}));
vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/utils/clack/index.js",
  )),
  confirmContinueIfNoOrDirtyGitRepo: vi.fn(),
  addSentryCliConfig: vi.fn(),
  getOrAskForProjectData: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/clack/mcp-config.js", () => ({
  offerProjectScopedMcpConfig: vi.fn(),
}));
vi.mock("@clack/prompts", async () => ({
  ...(await vi.importActual<object>("@clack/prompts")),
  confirm: vi.fn().mockResolvedValue(false),
}));

const OPTIONS: WizardOptions = { telemetryEnabled: false };

function projectData(
  selfHosted: boolean,
  sentryUrl: string,
  authToken = "sntrys_token",
): WizardProjectData {
  return {
    spotlight: false,
    replaySampleRates: DEFAULT_REPLAY_SAMPLE_RATES,
    selfHosted,
    sentryUrl,
    authToken,
    selectedProject: {
      id: "1",
      slug: "my-app",
      organization: { id: "1", slug: "my-org", name: "My Org" },
      keys: [{ dsn: { public: "https://key@o1.ingest.sentry.io/1" } }],
    },
  };
}

const MAIN_ACTIVITY_MANIFEST = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application>
    <activity android:name=".MainActivity">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
      </intent-filter>
    </activity>
  </application>
</manifest>
`;

describe("runAndroidWizard", () => {
  const originalCwd = process.cwd();
  let projectDir: string;

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.mocked(execute).mockResolvedValue("");
    vi.mocked(getOrAskForProjectData).mockResolvedValue(
      projectData(false, "https://sentry.io/"),
    );
    projectDir = mkdtempSync(path.join(tmpdir(), "android-wizard-test-"));
    process.chdir(projectDir);
    setWizardAnswers({
      logs: false,
      tracing: true,
      profiling: true,
      replay: false,
    });
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(projectDir, { recursive: true });
    setWizardAnswers({});
    vi.mocked(reportCliError).mockClear();
    vi.restoreAllMocks();
  });

  function writeApp(manifest: string): void {
    mkdirSync(path.join(projectDir, "app", "src", "main"), {
      recursive: true,
    });
    writeFileSync(
      path.join(projectDir, "app", "build.gradle"),
      `plugins {\n    id 'com.android.application'\n}\n\nandroid {\n    namespace 'com.example'\n}\n`,
    );
    writeFileSync(
      path.join(projectDir, "app", "src", "main", "AndroidManifest.xml"),
      manifest,
    );
  }

  function writeActivity(): string {
    const activityDir = path.join(
      projectDir,
      "app",
      "src",
      "main",
      "java",
      "com",
      "example",
    );
    mkdirSync(activityDir, { recursive: true });
    const activityFile = path.join(activityDir, "MainActivity.kt");
    writeFileSync(
      activityFile,
      `package com.example\n\nclass MainActivity : Activity() {\n    override fun onCreate(savedInstanceState: Bundle?) {\n        super.onCreate(savedInstanceState)\n    }\n}\n`,
    );
    return activityFile;
  }

  /** An app with a main activity, so the wizard runs to the end. */
  function writeAppWithActivity(): void {
    writeApp(MAIN_ACTIVITY_MANIFEST);
    writeActivity();
  }

  /** What the run wrote to stdout. */
  function output(): string {
    return vi
      .mocked(process.stdout.write)
      .mock.calls.map(([chunk]) => String(chunk))
      .join("");
  }

  async function expectNonZeroExit(message: string): Promise<void> {
    const error = await runAndroidWizard(OPTIONS).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(WizardExitError);
    expect((error as WizardExitError).exitCode).not.toBe(0);
    expect(reportCliError).not.toHaveBeenCalled();
    expect(output()).toContain(message);
  }

  it("exits non-zero without a Gradle project", async () => {
    await expectNonZeroExit("No Gradle project found.");
  });

  describe("Gradle plugin", () => {
    const manifestFile = () =>
      path.join(projectDir, "app", "src", "main", "AndroidManifest.xml");
    let activityFile: string;
    let setTag: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      writeApp(MAIN_ACTIVITY_MANIFEST);
      activityFile = writeActivity();
      setTag = vi.spyOn(Sentry, "setTag");
    });

    it("finishes the setup and blames the build environment when ./gradlew fails", async () => {
      const stderr =
        "FAILURE: Build failed with an exception.\n\n* What went wrong:\nAndroid Gradle plugin requires Java 17 to run. You are currently using Java 11.";
      vi.mocked(execute).mockRejectedValue(
        Object.assign(new Error(`Command failed: ./gradlew\n${stderr}`), {
          stdout: "",
          stderr,
        }),
      );

      await runAndroidWizard(OPTIONS);

      expect(readFileSync(manifestFile(), "utf8")).toContain("io.sentry.dsn");
      expect(readFileSync(activityFile, "utf8")).toContain(
        "Sentry.captureException",
      );
      expect(reportCliError).not.toHaveBeenCalled();
      expect(output()).toContain("The Gradle build failed after adding");
      expect(output()).toContain("rather than the Sentry plugin");
      expect(output()).toContain("You are currently using Java 11.");
      expect(output()).toContain(
        "https://docs.sentry.io/platforms/android/#install",
      );
      expect(output()).toContain("the Gradle build verification failed");
      expect(output()).not.toContain("Successfully installed");
      expect(setTag).toHaveBeenCalledWith("gradle-plugin-added", true);
      expect(setTag).toHaveBeenCalledWith("gradle-check", "failed");
    });

    it.skipIf(canBypassFilePermissions())(
      "exits non-zero with the plugin message when build.gradle can't be written",
      async () => {
        chmodSync(path.join(projectDir, "app", "build.gradle"), 0o444);

        await expectNonZeroExit("Could not add the");

        expect(output()).not.toContain("Gradle build failed");
        expect(execute).not.toHaveBeenCalled();
        expect(readFileSync(manifestFile(), "utf8")).toBe(
          MAIN_ACTIVITY_MANIFEST,
        );
        expect(setTag).toHaveBeenCalledWith("gradle-plugin-added", false);
        expect(setTag).toHaveBeenCalledWith("gradle-check", "skipped");
      },
    );

    it("reports success when ./gradlew passes", async () => {
      await runAndroidWizard(OPTIONS);

      expect(readFileSync(manifestFile(), "utf8")).toContain("io.sentry.dsn");
      expect(output()).toContain("Successfully installed");
      expect(output()).not.toContain("Gradle build failed");
      expect(output()).not.toContain("verification failed");
      expect(setTag).toHaveBeenCalledWith("gradle-plugin-added", true);
      expect(setTag).toHaveBeenCalledWith("gradle-check", "passed");
    });
  });

  it("exits non-zero without a main activity", async () => {
    writeApp(
      `<manifest><application><activity android:name=".Other" /></application></manifest>`,
    );

    await expectNonZeroExit(
      "Could not find the Activity with intent action MAIN",
    );
  });

  describe("user info manifest key", () => {
    function readManifest(): string {
      return readFileSync(
        path.join(projectDir, "app", "src", "main", "AndroidManifest.xml"),
        "utf8",
      );
    }

    it("writes data-collection.user-info when the wizard adds the plugin and the app declares no SDK", async () => {
      vi.mocked(fetchSdkVersion).mockResolvedValueOnce("6.28.0");
      writeAppWithActivity();

      await runAndroidWizard(OPTIONS);

      expect(readManifest()).toContain(
        '<meta-data android:name="io.sentry.data-collection.user-info" android:value="true" />',
      );
      expect(readManifest()).not.toContain("send-default-pii");
    });

    it("writes data-collection.user-info when the release registry can't be reached", async () => {
      vi.mocked(fetchSdkVersion).mockResolvedValueOnce(undefined);
      writeAppWithActivity();

      await runAndroidWizard(OPTIONS);

      expect(
        readFileSync(path.join(projectDir, "app", "build.gradle"), "utf8"),
      ).toContain("id 'io.sentry.android.gradle' version '6.29.0'");
      expect(readManifest()).toContain(
        '<meta-data android:name="io.sentry.data-collection.user-info" android:value="true" />',
      );
      expect(readManifest()).not.toContain("send-default-pii");
    });

    it("writes send-default-pii when the project already has the plugin", async () => {
      writeAppWithActivity();
      const appFile = path.join(projectDir, "app", "build.gradle");
      writeFileSync(
        appFile,
        readFileSync(appFile, "utf8").replace(
          "id 'com.android.application'",
          "id 'com.android.application'\n    id 'io.sentry.android.gradle' version '6.28.0'",
        ),
      );

      await runAndroidWizard(OPTIONS);

      expect(readManifest()).toContain(
        '<meta-data android:name="io.sentry.send-default-pii" android:value="true" />',
      );
      expect(readManifest()).not.toContain("data-collection.user-info");
    });
  });

  describe("sentry.properties", () => {
    beforeEach(async () => {
      const actual = await vi.importActual<
        typeof import("../../../../src/lib/wizard/utils/clack/index.js")
      >("../../../../src/lib/wizard/utils/clack/index.js");
      vi.mocked(addSentryCliConfig).mockImplementation(
        actual.addSentryCliConfig,
      );
      writeAppWithActivity();
    });

    function readProperties(): string {
      return readFileSync(path.join(projectDir, "sentry.properties"), "utf8");
    }

    it("writes defaults.url for a self-hosted project", async () => {
      vi.mocked(getOrAskForProjectData).mockResolvedValue(
        projectData(true, "https://sentry.example.com/"),
      );

      await runAndroidWizard(OPTIONS);

      expect(readProperties()).toContain("auth.token=sntrys_token");
      expect(readProperties()).toContain(
        "defaults.url=https://sentry.example.com/",
      );
    });

    it("writes no defaults.url for sentry.io", async () => {
      await runAndroidWizard(OPTIONS);

      expect(readProperties()).toContain("auth.token=sntrys_token");
      expect(readProperties()).not.toContain("defaults.url");
    });

    it("warns that other machines need SENTRY_AUTH_TOKEN for Release builds", async () => {
      await runAndroidWizard(OPTIONS);

      const text = output();
      expect(text).toContain(
        "sentry.properties holds your auth token and is gitignored",
      );
      expect(text).toContain("set SENTRY_AUTH_TOKEN to a token from:");
      expect(text).toContain("https://my-org.sentry.io/settings/auth-tokens/");
      expect(text).not.toContain("Release builds on this machine fail");
    });

    it("warns that this machine's Release build fails with the placeholder token", async () => {
      vi.mocked(getOrAskForProjectData).mockResolvedValue(
        projectData(true, "https://sentry.example.com/", DUMMY_AUTH_TOKEN),
      );

      await runAndroidWizard(OPTIONS);

      expect(readProperties()).toContain(`auth.token=${DUMMY_AUTH_TOKEN}`);
      const text = output();
      expect(text).toContain(
        "so Release builds on this machine fail at the Sentry upload too",
      );
      expect(text).toContain(
        "https://sentry.example.com/settings/my-org/auth-tokens/",
      );
      expect(text).toContain("set SENTRY_AUTH_TOKEN");
    });

    it("ends with a line about the token for Release builds elsewhere", async () => {
      await runAndroidWizard(OPTIONS);

      expect(output()).toMatch(
        /Successfully installed the Sentry Android SDK![\s\S]*Release builds on other machines and in CI need SENTRY_AUTH_TOKEN, since sentry\.properties is gitignored\./,
      );
    });

    it("tells a self-hosted project to set SENTRY_URL in CI too", async () => {
      vi.mocked(getOrAskForProjectData).mockResolvedValue(
        projectData(true, "https://sentry.example.com/"),
      );

      await runAndroidWizard(OPTIONS);

      const text = output();
      expect(text).toContain("holds your auth token and server URL");
      expect(text).toContain(
        "Also set SENTRY_URL to https://sentry.example.com/.",
      );
      expect(text).toMatch(
        /Successfully installed the Sentry Android SDK![\s\S]*Release builds on other machines and in CI need SENTRY_AUTH_TOKEN and SENTRY_URL, since sentry\.properties is gitignored\./,
      );
    });

    it("tells a self-hosted project with the placeholder token to set SENTRY_URL in CI too", async () => {
      vi.mocked(getOrAskForProjectData).mockResolvedValue(
        projectData(true, "https://sentry.example.com/", DUMMY_AUTH_TOKEN),
      );

      await runAndroidWizard(OPTIONS);

      const text = output();
      expect(text).toContain(
        "in CI, set SENTRY_AUTH_TOKEN and SENTRY_URL to https://sentry.example.com/,",
      );
      expect(text).toMatch(
        /Successfully installed the Sentry Android SDK![\s\S]*set SENTRY_AUTH_TOKEN and SENTRY_URL for Release builds on other machines and in CI\./,
      );
    });

    it("warns about the placeholder an earlier run left in sentry.properties", async () => {
      writeFileSync(
        path.join(projectDir, "sentry.properties"),
        `auth.token=${DUMMY_AUTH_TOKEN}\n`,
      );

      await runAndroidWizard(OPTIONS);

      expect(readProperties()).toContain(`auth.token=${DUMMY_AUTH_TOKEN}`);
      expect(output()).toContain(
        "so Release builds on this machine fail at the Sentry upload too",
      );
      expect(output()).toContain(
        "Replace the placeholder auth token in sentry.properties before building Release",
      );
    });

    it("does not warn about the placeholder when sentry.properties already has a real token", async () => {
      writeFileSync(
        path.join(projectDir, "sentry.properties"),
        "auth.token=sntrys_existing\n",
      );
      vi.mocked(getOrAskForProjectData).mockResolvedValue(
        projectData(false, "https://sentry.io/", DUMMY_AUTH_TOKEN),
      );

      await runAndroidWizard(OPTIONS);

      expect(readProperties()).toContain("auth.token=sntrys_existing");
      expect(output()).toContain(
        "sentry.properties holds your auth token and is gitignored",
      );
      expect(output()).not.toContain("Release builds on this machine fail");
    });

    it("does not mention SENTRY_URL for sentry.io", async () => {
      await runAndroidWizard(OPTIONS);

      expect(output()).not.toContain("SENTRY_URL");
    });

    it("ends by asking to replace the placeholder token", async () => {
      vi.mocked(getOrAskForProjectData).mockResolvedValue(
        projectData(false, "https://sentry.io/", DUMMY_AUTH_TOKEN),
      );

      await runAndroidWizard(OPTIONS);

      expect(output()).toMatch(
        /Successfully installed the Sentry Android SDK![\s\S]*Replace the placeholder auth token in sentry\.properties before building Release/,
      );
    });
  });

  describe("feature questions", () => {
    const PROFILING_SKIPPED =
      "Profiling: no (it only runs during traces, so it needs Tracing)";
    const SESSION_SAMPLE_RATE =
      '<meta-data android:name="io.sentry.session-replay.session-sample-rate" android:value="0.1" />';
    const ON_ERROR_SAMPLE_RATE =
      '<meta-data android:name="io.sentry.session-replay.on-error-sample-rate" android:value="1.0" />';
    let setTag: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      setTag = vi.spyOn(Sentry, "setTag");
      writeAppWithActivity();
    });

    function readManifest(): string {
      return readFileSync(
        path.join(projectDir, "app", "src", "main", "AndroidManifest.xml"),
        "utf8",
      );
    }

    const FLAGS = ["tracing", "logs", "profiling", "replay"] as const;

    /** Answer the asked questions with `answers`, keyed by flag; return the flags asked, in order. */
    function answerQuestions(
      answers: Partial<Record<(typeof FLAGS)[number], boolean>>,
    ): string[] {
      const asked: string[] = [];
      vi.spyOn(terminal, "select").mockImplementation(({ message }) => {
        const flag = FLAGS.find(
          (candidate) => message === answerFlagQuestion(candidate),
        );
        if (!flag) {
          throw new Error(`Unexpected question: ${message}`);
        }
        asked.push(flag);
        return Promise.resolve(answers[flag] ?? true);
      });
      return asked;
    }

    it.each([
      {
        flags: "--no-tracing",
        answers: { logs: false, tracing: false, replay: false },
      },
      {
        flags: "--no-tracing --profiling",
        answers: {
          logs: false,
          tracing: false,
          profiling: true,
          replay: false,
        },
      },
    ])("$flags skips the Profiling question", async ({ answers }) => {
      setWizardAnswers(answers);
      const asked = answerQuestions({});

      await runAndroidWizard(OPTIONS);

      expect(asked).toEqual([]);
      expect(output()).toContain(PROFILING_SKIPPED);
      expect(readManifest()).toContain("io.sentry.dsn");
      expect(readManifest()).not.toContain("io.sentry.traces.");
      expect(setTag).toHaveBeenCalledWith("enable-tracing", false);
      expect(setTag).toHaveBeenCalledWith("enable-profiling", false);
    });

    it("--tracing --no-profiling writes tracing without profiling", async () => {
      setWizardAnswers({
        logs: false,
        tracing: true,
        profiling: false,
        replay: false,
      });

      await runAndroidWizard(OPTIONS);

      expect(output()).not.toContain(PROFILING_SKIPPED);
      expect(readManifest()).toContain(
        '<meta-data android:name="io.sentry.traces.sample-rate" android:value="1.0" />',
      );
      expect(readManifest()).toContain(
        '<meta-data android:name="io.sentry.traces.user-interaction.enable" android:value="true" />',
      );
      expect(readManifest()).not.toContain("io.sentry.traces.profiling");
      expect(setTag).toHaveBeenCalledWith("enable-tracing", true);
      expect(setTag).toHaveBeenCalledWith("enable-profiling", false);
    });

    it("asks Tracing, Logs, Profiling, then Session Replay when no flags are given", async () => {
      setWizardAnswers({});
      const asked = answerQuestions({});

      await runAndroidWizard(OPTIONS);

      expect(asked).toEqual(["tracing", "logs", "profiling", "replay"]);
      // Yes to everything gives today's setup plus profiling and Session Replay.
      expect(readManifest()).toContain("io.sentry.traces.sample-rate");
      expect(readManifest()).toContain(
        "io.sentry.traces.user-interaction.enable",
      );
      expect(readManifest()).toContain(
        '<meta-data android:name="io.sentry.traces.profiling.session-sample-rate" android:value="1.0" />',
      );
      expect(readManifest()).toContain(
        '<meta-data android:name="io.sentry.traces.profiling.lifecycle" android:value="trace" />',
      );
      expect(readManifest()).toContain(SESSION_SAMPLE_RATE);
      expect(readManifest()).toContain(ON_ERROR_SAMPLE_RATE);
      expect(readManifest()).toContain("io.sentry.logs.enabled");
      expect(output()).toContain(
        "Session Replay will be enabled with default settings (session-sample-rate: 0.1, on-error-sample-rate: 1.0).",
      );
      expect(output()).toContain("all text content and images will be masked");
      expect(setTag).toHaveBeenCalledWith("enable-tracing", true);
      expect(setTag).toHaveBeenCalledWith("enable-profiling", true);
      expect(setTag).toHaveBeenCalledWith("enable-logs", true);
      expect(setTag).toHaveBeenCalledWith("enable-session-replay", true);
    });

    it("doesn't ask Profiling when Tracing is answered no, but still asks Session Replay", async () => {
      setWizardAnswers({});
      const asked = answerQuestions({ tracing: false });

      await runAndroidWizard(OPTIONS);

      expect(asked).toEqual(["tracing", "logs", "replay"]);
      expect(output()).toContain(PROFILING_SKIPPED);
      expect(readManifest()).not.toContain("io.sentry.traces.");
      expect(readManifest()).toContain(SESSION_SAMPLE_RATE);
      expect(readManifest()).toContain(ON_ERROR_SAMPLE_RATE);
    });

    it("asks nothing when the manifest already configures Sentry, and leaves it as it is", async () => {
      const configured = MAIN_ACTIVITY_MANIFEST.replace(
        "  </application>",
        '    <meta-data android:name="io.sentry.dsn" android:value="x" />\n  </application>',
      );
      writeApp(configured);
      setWizardAnswers({});
      const asked = answerQuestions({});

      await runAndroidWizard(OPTIONS);

      expect(asked).toEqual([]);
      expect(readManifest()).toBe(configured);
      expect(output()).toContain(
        "AndroidManifest.xml already configures the Sentry SDK, so the Tracing, Logs, Profiling and Session Replay options stay as they are.",
      );
    });

    it("--no-replay writes no Session Replay keys", async () => {
      setWizardAnswers({ replay: false });
      const asked = answerQuestions({});

      await runAndroidWizard(OPTIONS);

      expect(asked).toEqual(["tracing", "logs", "profiling"]);
      expect(readManifest()).toContain("io.sentry.dsn");
      expect(readManifest()).not.toContain("io.sentry.session-replay.");
      expect(output()).not.toContain("Session Replay will be enabled");
      expect(setTag).toHaveBeenCalledWith("enable-session-replay", false);
    });
  });
});
