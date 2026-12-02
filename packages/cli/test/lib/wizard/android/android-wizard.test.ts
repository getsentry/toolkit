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
import { runAndroidWizard } from "../../../../src/lib/wizard/android/android-wizard.js";
import { reportCliError } from "../../../../src/lib/error-reporting.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";
import { WizardExitError } from "../../../../src/lib/errors.js";
import { execute } from "../../../../src/lib/wizard/utils/bash.js";
import {
  addSentryCliConfig,
  getOrAskForProjectData,
} from "../../../../src/lib/wizard/utils/clack/index.js";
import { setWizardAnswers } from "../../../../src/lib/wizard/utils/answers.js";
import type { WizardProjectData } from "../../../../src/lib/wizard/utils/project-data.js";
import type { WizardOptions } from "../../../../src/lib/wizard/utils/types.js";

vi.mock("../../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/bash.js", () => ({
  execute: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/release-registry.js", () => ({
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
): WizardProjectData {
  return {
    spotlight: false,
    selfHosted,
    sentryUrl,
    authToken: "sntrys_token",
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
    setWizardAnswers({ logs: false });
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

    it("exits non-zero with the plugin message when build.gradle can't be written", async () => {
      chmodSync(path.join(projectDir, "app", "build.gradle"), 0o444);

      await expectNonZeroExit("Could not add the");

      expect(output()).not.toContain("Gradle build failed");
      expect(execute).not.toHaveBeenCalled();
      expect(readFileSync(manifestFile(), "utf8")).toBe(MAIN_ACTIVITY_MANIFEST);
      expect(setTag).toHaveBeenCalledWith("gradle-plugin-added", false);
      expect(setTag).toHaveBeenCalledWith("gradle-check", "skipped");
    });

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

  describe("sentry.properties", () => {
    beforeEach(async () => {
      const actual = await vi.importActual<
        typeof import("../../../../src/lib/wizard/utils/clack/index.js")
      >("../../../../src/lib/wizard/utils/clack/index.js");
      vi.mocked(addSentryCliConfig).mockImplementation(
        actual.addSentryCliConfig,
      );
      writeApp(MAIN_ACTIVITY_MANIFEST);
      writeActivity();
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
  });
});
