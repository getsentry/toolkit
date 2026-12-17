import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runFlutterWizard } from "../../../../src/lib/wizard/flutter/flutter-wizard.js";
import { reportCliError } from "../../../../src/lib/error-reporting.js";
import { execute } from "../../../../src/lib/wizard/utils/bash.js";
import { WizardExitError } from "../../../../src/lib/errors.js";
import {
  featureSelectionPrompt,
  showCopyPasteInstructions,
} from "../../../../src/lib/wizard/utils/clack/index.js";
import { clack } from "../../../../src/lib/wizard/utils/clack/prompts.js";
import type { WizardOptions } from "../../../../src/lib/wizard/utils/types.js";

vi.mock("../../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));
// No Flutter SDK by default; tests that need one set `flutter --version`.
vi.mock("../../../../src/lib/wizard/utils/bash.js", () => ({
  execute: vi.fn().mockRejectedValue(new Error("flutter: not found")),
}));
vi.mock("../../../../src/lib/wizard/utils/release-registry.js", () => ({
  fetchSdkVersion: vi.fn().mockResolvedValue("9.0.0"),
}));
vi.mock("../../../../src/lib/wizard/utils/clack/mcp-config.js", () => ({
  offerProjectScopedMcpConfig: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/utils/clack/index.js",
  )),
  confirmContinueIfNoOrDirtyGitRepo: vi.fn(),
  showCopyPasteInstructions: vi.fn(),
  featureSelectionPrompt: vi
    .fn()
    .mockResolvedValue({ tracing: true, replay: false }),
  getOrAskForProjectData: vi.fn().mockResolvedValue({
    spotlight: false,
    selfHosted: false,
    sentryUrl: "https://sentry.io/",
    authToken: "sntrys_token",
    selectedProject: {
      id: "1",
      slug: "my-app",
      organization: { id: "1", slug: "my-org", name: "My Org" },
      keys: [{ dsn: { public: "https://key@o1.ingest.sentry.io/1" } }],
    },
  }),
}));

const OPTIONS: WizardOptions = { telemetryEnabled: false };

const PUBSPEC = `name: flutter_example

dependencies:
  flutter:
    sdk: flutter

dev_dependencies:
  flutter_lints: ^2.0.0
`;

describe("runFlutterWizard", () => {
  const originalCwd = process.cwd();
  let projectDir: string;

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    projectDir = mkdtempSync(path.join(tmpdir(), "flutter-wizard-test-"));
    process.chdir(projectDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(projectDir, { recursive: true });
    vi.mocked(reportCliError).mockClear();
    vi.mocked(showCopyPasteInstructions).mockClear();
    vi.mocked(execute).mockClear();
    vi.restoreAllMocks();
  });

  function copyPasteFiles(): string[] {
    return vi
      .mocked(showCopyPasteInstructions)
      .mock.calls.map(([opts]) => ("filename" in opts ? opts.filename : ""));
  }

  it("exits non-zero without a pubspec.yaml", async () => {
    const error = await runFlutterWizard(OPTIONS).catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(WizardExitError);
    expect((error as WizardExitError).exitCode).not.toBe(0);
    expect(reportCliError).not.toHaveBeenCalled();
  });

  it("shows the main.dart snippet when there is no lib/ directory", async () => {
    writeFileSync(path.join(projectDir, "pubspec.yaml"), PUBSPEC);

    await runFlutterWizard(OPTIONS);

    expect(copyPasteFiles()).toEqual(["main.dart"]);
    expect(reportCliError).not.toHaveBeenCalled();
  });

  it.each([
    "import 'package:sentry_flutter/sentry_flutter.dart';\n\n",
    "// import 'package:sentry_flutter/sentry_flutter.dart';\n\n",
  ])(
    "adds SentryFlutter.init when main.dart only imports Sentry (%#)",
    async (imports) => {
      writeFileSync(path.join(projectDir, "pubspec.yaml"), PUBSPEC);
      mkdirSync(path.join(projectDir, "lib"));
      const mainFile = path.join(projectDir, "lib", "main.dart");
      writeFileSync(
        mainFile,
        `${imports}void main() {\n  runApp(const MyApp());\n}\n`,
      );

      await runFlutterWizard(OPTIONS);

      expect(readFileSync(mainFile, "utf8")).toContain("SentryFlutter.init(");
      expect(copyPasteFiles()).toEqual([]);
    },
  );

  it("points the outro at a debug run and a build that writes the obfuscation map", async () => {
    const outro = vi.spyOn(clack, "outro");
    writeFileSync(path.join(projectDir, "pubspec.yaml"), PUBSPEC);
    mkdirSync(path.join(projectDir, "lib"));
    writeFileSync(
      path.join(projectDir, "lib", "main.dart"),
      "import 'package:flutter/material.dart';\n\nvoid main() {\n  runApp(const MyApp());\n}\n",
    );

    await runFlutterWizard(OPTIONS);

    const message = outro.mock.calls[0]?.[0] ?? "";
    expect(message).toContain(
      "test error that will trigger when the app starts in debug mode",
    );
    expect(message).toContain(
      "flutter build apk --obfuscate --split-debug-info=build/debug-info --extra-gen-snapshot-options=--save-obfuscation-map=build/app/obfuscation.map.json",
    );
    expect(message).toContain("dart run sentry_dart_plugin");
    expect(
      readFileSync(path.join(projectDir, "pubspec.yaml"), "utf8"),
    ).toContain("dart_symbol_map_path: build/app/obfuscation.map.json");
  });

  it("exits when the feature prompt is cancelled", async () => {
    writeFileSync(path.join(projectDir, "pubspec.yaml"), PUBSPEC);
    mkdirSync(path.join(projectDir, "lib"));
    writeFileSync(
      path.join(projectDir, "lib", "main.dart"),
      "void main() {\n  runApp(const MyApp());\n}\n",
    );
    vi.mocked(featureSelectionPrompt).mockRejectedValueOnce(
      new WizardExitError(0),
    );

    await expect(runFlutterWizard(OPTIONS)).rejects.toBeInstanceOf(
      WizardExitError,
    );
    expect(copyPasteFiles()).toEqual([]);
    expect(reportCliError).not.toHaveBeenCalled();
  });

  it("shows the main.dart snippet and leaves main.dart alone without runApp", async () => {
    const outro = vi.spyOn(clack, "outro");
    writeFileSync(path.join(projectDir, "pubspec.yaml"), PUBSPEC);
    mkdirSync(path.join(projectDir, "lib"));
    const mainFile = path.join(projectDir, "lib", "main.dart");
    const main = "void main() {\n  bootstrap();\n}\n";
    writeFileSync(mainFile, main);

    await runFlutterWizard(OPTIONS);

    expect(copyPasteFiles()).toEqual(["main.dart"]);
    expect(readFileSync(mainFile, "utf8")).toBe(main);
    expect(reportCliError).not.toHaveBeenCalled();
    expect(outro.mock.calls[0]?.[0]).not.toContain("test error");
  });

  it("adds sentry_flutter 9.x when the Flutter SDK is older than 3.44", async () => {
    vi.mocked(execute).mockResolvedValueOnce(
      JSON.stringify({ frameworkVersion: "3.41.9", dartSdkVersion: "3.11.5" }),
    );
    writeFileSync(path.join(projectDir, "pubspec.yaml"), PUBSPEC);

    await runFlutterWizard(OPTIONS);

    expect(readFileSync(path.join(projectDir, "pubspec.yaml"), "utf8")).toMatch(
      /^ {2}sentry_flutter: \^9\.30\.2$/m,
    );
  });

  it("doesn't check the Flutter SDK when pubspec.yaml has sentry_flutter", async () => {
    writeFileSync(
      path.join(projectDir, "pubspec.yaml"),
      PUBSPEC.replace(
        "    sdk: flutter\n",
        "    sdk: flutter\n  sentry_flutter: ^8.0.0\n",
      ),
    );

    await runFlutterWizard(OPTIONS);

    expect(execute).not.toHaveBeenCalled();
    expect(readFileSync(path.join(projectDir, "pubspec.yaml"), "utf8")).toMatch(
      /^ {2}sentry_flutter: \^8\.0\.0$/m,
    );
  });
});
