/**
 * The SDK version an iOS project with SwiftPM autolinking needs: 8.29.0, the
 * first with a Package.swift. The wizard checks it before it changes any
 * file, and keeps 6.12.0 for CocoaPods projects.
 */

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WizardExitError } from "../../../../src/lib/errors.js";
import { runReactNativeWizardWithTelemetry } from "../../../../src/lib/wizard/react-native/react-native-wizard.js";
import {
  setWizardAnswers,
  type WizardAnswers,
} from "../../../../src/lib/wizard/utils/answers.js";
import {
  getOrAskForProjectData,
  getPackageDotJson,
  installPackage,
} from "../../../../src/lib/wizard/utils/clack/index.js";
import { clack } from "../../../../src/lib/wizard/utils/clack/prompts.js";
import { DEFAULT_REPLAY_SAMPLE_RATES } from "../../../../src/lib/wizard/utils/replay-sample-rates.js";

const mocks = vi.hoisted(() => ({ isatty: vi.fn() }));

vi.mock("node:tty", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:tty")>()),
  isatty: mocks.isatty,
}));
vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/utils/clack/index.js",
  )),
  confirmContinueIfNoOrDirtyGitRepo: vi.fn(),
  getPackageDotJson: vi.fn(),
  ensurePackageIsInstalled: vi.fn(),
  installPackage: vi.fn(),
  getOrAskForProjectData: vi.fn(),
  runPrettierIfInstalled: vi.fn(),
}));

const FLAGS: WizardAnswers = {
  tracing: false,
  logs: false,
  replay: false,
  feedback: false,
  "pod-install": false,
  mcp: false,
};

const XCODE_FIXTURE = path.join(
  import.meta.dirname,
  "../../../fixtures/wizard/apple/xcode-15-compatible-project/Project.xcodeproj",
);

/** The local package that React Native's SwiftPM autolinking adds. */
const AUTOLINKING_PACKAGE = `/* Begin XCLocalSwiftPackageReference section */
\t\tC2FECF1430FDAAE3BF355839 /* XCLocalSwiftPackageReference "build/generated/autolinking" */ = {isa = XCLocalSwiftPackageReference; relativePath = build/generated/autolinking;};
/* End XCLocalSwiftPackageReference section */
`;

const APP_JS =
  "import React from 'react';\n\nexport default function App() {\n  return null;\n}\n";

function packageJson(sdkVersion: string) {
  return {
    dependencies: {
      "react-native": "0.84.0",
      "@sentry/react-native": sdkVersion,
    },
  };
}

/** A bare React Native project whose iOS app uses SwiftPM or CocoaPods. */
function writeProject(dir: string, ios: "swiftpm" | "cocoapods"): void {
  writeFileSync(path.join(dir, "App.js"), APP_JS);
  writeFileSync(
    path.join(dir, "metro.config.js"),
    "const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');\n\nmodule.exports = mergeConfig(getDefaultConfig(__dirname), {});\n",
  );
  const xcodeproj = path.join(dir, "ios", "MyApp.xcodeproj");
  mkdirSync(path.join(dir, "ios"));
  cpSync(XCODE_FIXTURE, xcodeproj, { recursive: true });
  if (ios === "swiftpm") {
    const pbxproj = path.join(xcodeproj, "project.pbxproj");
    writeFileSync(
      pbxproj,
      readFileSync(pbxproj, "utf8").replace(
        "\tobjects = {\n",
        `\tobjects = {\n${AUTOLINKING_PACKAGE}`,
      ),
    );
  } else {
    writeFileSync(
      path.join(dir, "ios", "Podfile"),
      "target 'MyApp' do\n  config = use_native_modules!\nend\n",
    );
  }
}

describe("React Native SDK version on the SwiftPM path", () => {
  const originalCwd = process.cwd();
  let projectDir: string;

  beforeEach(() => {
    mocks.isatty.mockReturnValue(false);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(clack, "outro").mockImplementation(() => undefined);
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
    projectDir = mkdtempSync(path.join(tmpdir(), "rn-wizard-swiftpm-"));
    process.chdir(projectDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(projectDir, { recursive: true, force: true });
    setWizardAnswers({});
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  /** Run the wizard with `sdkVersion` installed after the update offer. */
  async function run(
    sdkVersion: string,
    answers: WizardAnswers = {},
  ): Promise<unknown> {
    vi.mocked(getPackageDotJson).mockResolvedValue(packageJson(sdkVersion));
    setWizardAnswers({ ...FLAGS, ...answers });
    return await runReactNativeWizardWithTelemetry({
      telemetryEnabled: false,
    }).catch((error: unknown) => error);
  }

  function output(): string {
    return stripVTControlCharacters(
      vi
        .mocked(process.stdout.write)
        .mock.calls.map(([chunk]) => String(chunk))
        .join(""),
    );
  }

  it("stops before changing files when SwiftPM has an SDK below 8.29.0", async () => {
    writeProject(projectDir, "swiftpm");

    const error = await run("8.28.0", { "continue-unsupported": false });

    expect(error).toBeInstanceOf(WizardExitError);
    expect((error as WizardExitError).exitCode).toBe(0);
    expect(installPackage).toHaveBeenCalledWith(
      expect.objectContaining({
        packageName: "@sentry/react-native",
        alreadyInstalled: true,
      }),
    );
    expect(output()).toContain("@sentry/react-native@8.28.0");
    expect(output()).toContain(
      "The iOS project uses Swift Package Manager, which needs @sentry/react-native 8.29.0 or later",
    );
    expect(readFileSync(path.join(projectDir, "App.js"), "utf8")).toBe(APP_JS);
  });

  it("goes on when the offered update installs 8.29.0 or later", async () => {
    writeProject(projectDir, "swiftpm");
    vi.mocked(getPackageDotJson).mockResolvedValueOnce(packageJson("8.28.0"));

    await expect(
      run("8.39.0", { "continue-unsupported": false }),
    ).resolves.toBeUndefined();

    expect(output()).not.toContain("unsupported version");
  });

  it("sets up a SwiftPM project with 8.29.0", async () => {
    writeProject(projectDir, "swiftpm");

    await expect(run("8.29.0")).resolves.toBeUndefined();

    expect(output()).not.toContain("unsupported version");
    expect(readFileSync(path.join(projectDir, "App.js"), "utf8")).toContain(
      "Sentry.init(",
    );
  });

  it("keeps 6.12.0 as the minimum for CocoaPods", async () => {
    writeProject(projectDir, "cocoapods");

    await expect(run("8.28.0")).resolves.toBeUndefined();

    expect(output()).not.toContain("unsupported version");
    expect(output()).not.toContain("Swift Package Manager, which needs");
  });
});
