/**
 * A bare React Native project set up with every question answered by a flag,
 * as `sentry wizard react-native … < /dev/null` runs it: `pod install` is
 * answered by `--pod-install`/`--no-pod-install`, and without a terminal the
 * closing "Have you successfully sent a test event?" question is skipped, so
 * the run finishes instead of stopping at a prompt.
 */

import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { podInstall } from "../../../../src/lib/wizard/react-native/cocoapod.js";
import { runReactNativeWizardWithTelemetry } from "../../../../src/lib/wizard/react-native/react-native-wizard.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";
import {
  answerFlagQuestion,
  setWizardAnswers,
  type WizardAnswers,
} from "../../../../src/lib/wizard/utils/answers.js";
import { getOrAskForProjectData } from "../../../../src/lib/wizard/utils/clack/index.js";
import {
  clack,
  terminal,
} from "../../../../src/lib/wizard/utils/clack/prompts.js";
import { DEFAULT_REPLAY_SAMPLE_RATES } from "../../../../src/lib/wizard/utils/replay-sample-rates.js";

const mocks = vi.hoisted(() => ({ isatty: vi.fn() }));

// `pod install` is only offered on macOS; run as on macOS on every host.
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  platform: () => "darwin",
}));
vi.mock("node:tty", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:tty")>()),
  isatty: mocks.isatty,
}));
vi.mock("../../../../src/lib/wizard/react-native/cocoapod.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/react-native/cocoapod.js",
  )),
  podInstall: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/utils/clack/index.js",
  )),
  confirmContinueIfNoOrDirtyGitRepo: vi.fn(),
  getPackageDotJson: vi.fn().mockResolvedValue({
    dependencies: {
      "react-native": "0.80.0",
      "@sentry/react-native": "7.0.0",
    },
  }),
  ensurePackageIsInstalled: vi.fn(),
  installPackage: vi.fn(),
  getOrAskForProjectData: vi.fn(),
  runPrettierIfInstalled: vi.fn(),
}));

/** Every flag the React Native wizard reads, as the e2e tests pass them. */
const EVERY_FLAG: WizardAnswers = {
  tracing: true,
  profiling: true,
  logs: true,
  replay: true,
  feedback: true,
  "pod-install": true,
  mcp: false,
};

const ISSUES_URL = "https://my-org.sentry.io/issues/?project=1";

const XCODE_FIXTURE = path.join(
  import.meta.dirname,
  "../../../fixtures/wizard/apple/xcode-15-compatible-project/Project.xcodeproj",
);

/** Write a bare React Native project, as `npx @react-native-community/cli init` makes, to `dir`. */
function writeBareProject(dir: string): void {
  writeFileSync(
    path.join(dir, "App.js"),
    "import React from 'react';\n\nexport default function App() {\n  return null;\n}\n",
  );
  writeFileSync(
    path.join(dir, "metro.config.js"),
    `const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');

const config = {};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
`,
  );
  writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  mkdirSync(path.join(dir, "ios"));
  writeFileSync(
    path.join(dir, "ios", "Podfile"),
    "platform :ios, min_ios_version_supported\n\ntarget 'MyApp' do\n  config = use_native_modules!\nend\n",
  );
  cpSync(XCODE_FIXTURE, path.join(dir, "ios", "MyApp.xcodeproj"), {
    recursive: true,
  });
  mkdirSync(path.join(dir, "android", "app"), { recursive: true });
  writeFileSync(
    path.join(dir, "android", "app", "build.gradle"),
    `apply plugin: "com.android.application"

android {
    namespace "com.myapp"
    defaultConfig {
        applicationId "com.myapp"
    }
}
`,
  );
}

describe("sentry wizard react-native without a terminal", () => {
  const originalCwd = process.cwd();
  let projectDir: string;
  let setTag: ReturnType<typeof vi.spyOn>;
  let outro: ReturnType<typeof vi.spyOn>;
  let confirm: ReturnType<typeof vi.spyOn>;
  let select: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mocks.isatty.mockReturnValue(false);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    setTag = vi.spyOn(Sentry, "setTag");
    outro = vi.spyOn(clack, "outro").mockImplementation(() => undefined);
    // A question that no flag answers would stop a run without a terminal,
    // so every prompt fails the test unless a test answers it.
    const unexpected = ({ message }: { message: string }) =>
      Promise.reject(new Error(`Unexpected question: ${message}`));
    select = vi.spyOn(terminal, "select").mockImplementation(unexpected);
    confirm = vi.spyOn(terminal, "confirm").mockImplementation(unexpected);
    vi.spyOn(terminal, "text").mockImplementation(unexpected);
    vi.spyOn(terminal, "multiselect").mockImplementation(unexpected);
    vi.mocked(getOrAskForProjectData).mockResolvedValue({
      spotlight: false,
      replaySampleRates: DEFAULT_REPLAY_SAMPLE_RATES,
      selfHosted: false,
      sentryUrl: "https://sentry.io/",
      authToken: "sntrys_token",
      selectedProject: {
        id: "1",
        slug: "my-app",
        organization: { id: "1", slug: "my-org", name: "My Org" },
        keys: [{ dsn: { public: "https://key@o1.ingest.sentry.io/1" } }],
      },
    });
    projectDir = mkdtempSync(path.join(tmpdir(), "rn-wizard-no-terminal-"));
    writeBareProject(projectDir);
    process.chdir(projectDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(projectDir, { recursive: true, force: true });
    setWizardAnswers({});
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  async function run(flags: WizardAnswers): Promise<void> {
    setWizardAnswers(flags);
    await runReactNativeWizardWithTelemetry({ telemetryEnabled: false });
  }

  /** What the run wrote to stdout. */
  function output(): string {
    return vi
      .mocked(process.stdout.write)
      .mock.calls.map(([chunk]) => String(chunk))
      .join("");
  }

  it("finishes with every flag and ends with an outro that says how to check the setup", async () => {
    await expect(run(EVERY_FLAG)).resolves.toBeUndefined();

    expect(select).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(podInstall).toHaveBeenCalledWith("ios");
    expect(setTag).toHaveBeenCalledWith(
      "user-confirmed-first-error",
      "skipped",
    );
    expect(outro).toHaveBeenCalledOnce();
    const message = String(outro.mock.calls[0]?.[0]);
    expect(message).toContain("Sentry is set up!");
    expect(message).toContain("Send a test event");
    expect(message).toContain(ISSUES_URL);
    expect(message).toContain(
      "https://github.com/getsentry/sentry-react-native/issues",
    );
  });

  it.each([
    { flag: "--pod-install", answer: true },
    { flag: "--no-pod-install", answer: false },
  ])(
    "$flag answers the pod install question without a prompt",
    async ({ flag, answer }) => {
      await run({ ...EVERY_FLAG, "pod-install": answer });

      expect(select).not.toHaveBeenCalled();
      expect(output()).toContain(
        `pod install: ${answer ? "yes" : "no"} (${flag})`,
      );
      expect(vi.mocked(podInstall).mock.calls.length).toBe(answer ? 1 : 0);
      expect(
        stripVTControlCharacters(output()).includes(
          "Run cd ios && pod install before building.",
        ),
      ).toBe(!answer);
      expect(setTag).toHaveBeenCalledWith("continue-with-pod-install", answer);
    },
  );

  it("asks the pod install question with Yes first when no flag answers it", async () => {
    select.mockResolvedValue(true);
    const { "pod-install": _, ...flags } = EVERY_FLAG;

    await run(flags);

    expect(select).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledWith(
      expect.objectContaining({
        message: answerFlagQuestion("pod-install"),
        initialValue: true,
      }),
    );
    expect(podInstall).toHaveBeenCalledWith("ios");
  });

  it("asks the closing question in a terminal", async () => {
    mocks.isatty.mockReturnValue(true);
    confirm.mockResolvedValue(true);

    await run(EVERY_FLAG);

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Have you successfully sent a test event?",
      }),
    );
    expect(setTag).toHaveBeenCalledWith("user-confirmed-first-error", true);
    expect(String(outro.mock.calls[0]?.[0])).toContain("Everything is set up!");
  });
});
