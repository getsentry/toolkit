import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAppleWizard } from "../../../../src/lib/wizard/apple/apple-wizard.js";
import { getRunScriptTemplate } from "../../../../src/lib/wizard/apple/templates.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";
import {
  answerFlagQuestion,
  setWizardAnswers,
} from "../../../../src/lib/wizard/utils/answers.js";
import { getOrAskForProjectData } from "../../../../src/lib/wizard/utils/clack/index.js";
import { terminal } from "../../../../src/lib/wizard/utils/clack/prompts.js";
import type { WizardProjectData } from "../../../../src/lib/wizard/utils/project-data.js";
import { DEFAULT_REPLAY_SAMPLE_RATES } from "../../../../src/lib/wizard/utils/replay-sample-rates.js";

vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/utils/clack/index.js",
  )),
  confirmContinueIfNoOrDirtyGitRepo: vi.fn(),
  getOrAskForProjectData: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/clack/mcp-config.js", () => ({
  offerProjectScopedMcpConfig: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/apple/check-installed-cli.js", () => ({
  checkInstalledCLI: vi.fn(),
}));

const appleFixturesPath = path.resolve(
  __dirname,
  "../../../fixtures/wizard/apple",
);

const PROJECT_DATA: WizardProjectData = {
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
};

const SUCCESS_MESSAGE = "Sentry was successfully added to your project!";
const NOT_LINKED_WARNING =
  "The wizard couldn't add the Sentry package to the Project target.";
const XCODEGEN_DROPS_CHANGES_WARNING =
  "the next `xcodegen generate` drops the wizard's changes to the Project target unless you add them to project.yml:";

/**
 * The `project.yml` lines the wizard prints for the Project target, in order
 * and with their indentation. The script lines between `script: |` and
 * `settings:` are checked separately.
 */
const XCODEGEN_YAML_LINES = [
  "packages:",
  "  Sentry:",
  "    url: https://github.com/getsentry/sentry-cocoa",
  "    majorVersion: 9.0.0",
  "targets:",
  "  Project:",
  "    dependencies:",
  "      - package: Sentry",
  "        product: Sentry",
  "    postBuildScripts:",
  "      - name: Upload Debug Symbols to Sentry",
  "        inputFiles:",
  "          - ${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${TARGET_NAME}",
  "        script: |",
  "    settings:",
  "      base:",
  "        DEBUG_INFORMATION_FORMAT: dwarf-with-dsym",
  '        ENABLE_USER_SCRIPT_SANDBOXING: "NO"',
];

/**
 * Check the printed `project.yml` block: its lines, in order, and the upload
 * script as a block scalar under `script: |`, with every non-empty line
 * indented past the key.
 */
function expectXcodeGenYaml(output: string): void {
  // Printed outside clack's gutter, so the lines can be pasted as is.
  const lines = output.split("\n");
  let index = 0;
  for (const expected of XCODEGEN_YAML_LINES) {
    const found = lines.indexOf(expected, index);
    expect(found, `missing or out of order: ${expected}`).toBeGreaterThan(-1);
    index = found + 1;
  }

  const scriptStart = lines.indexOf("        script: |") + 1;
  const scriptEnd = lines.indexOf("    settings:", scriptStart);
  const script = lines.slice(scriptStart, scriptEnd);
  for (const line of script) {
    expect(line === "" || line.startsWith("          ")).toBe(true);
  }
  const scriptText = `${script.map((line) => line.slice(10)).join("\n")}\n`;
  expect(scriptText).toContain("export SENTRY_ORG=my-org");
  expect(scriptText).toContain("export SENTRY_PROJECT=my-app");
  // The same script the wizard writes to the build phase.
  expect(scriptText).toBe(getRunScriptTemplate("my-org", "my-app", true));

  expect(output).toContain("Then run `xcodegen generate`.");
}

describe("runAppleWizard", () => {
  let projectDir: string;
  let setTag: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    setTag = vi.spyOn(Sentry, "setTag");
    vi.mocked(getOrAskForProjectData).mockResolvedValue(PROJECT_DATA);
    projectDir = mkdtempSync(path.join(tmpdir(), "apple-wizard-test-"));
    setWizardAnswers({
      logs: false,
      tracing: true,
      profiling: true,
      replay: false,
    });
  });

  afterEach(() => {
    rmSync(projectDir, { recursive: true });
    setWizardAnswers({});
    vi.restoreAllMocks();
  });

  function copyFixture(name: string): void {
    cpSync(path.join(appleFixturesPath, name), projectDir, { recursive: true });
  }

  async function runWizard(): Promise<string> {
    await runAppleWizard({ projectDir, telemetryEnabled: false });
    return vi
      .mocked(process.stdout.write)
      .mock.calls.map(([chunk]) => String(chunk))
      .join("");
  }

  function mainAppSource(): string {
    return readFileSync(
      path.join(projectDir, "Sources/MainApp.swift"),
      "utf-8",
    );
  }

  describe("target without a Frameworks build phase", () => {
    it("warns with XcodeGen instructions and doesn't report success", async () => {
      copyFixture("xcodegen-no-frameworks-build-phase");

      const output = await runWizard();

      expect(output).toContain(NOT_LINKED_WARNING);
      expectXcodeGenYaml(output);
      expect(output).toContain("Sentry setup is incomplete");
      expect(output).not.toContain(SUCCESS_MESSAGE);
      expect(setTag).toHaveBeenCalledWith("spm-package-linked", false);
      // The snippet still goes in, so the app works once the package is added.
      expect(mainAppSource()).toContain("import Sentry");
    });

    it("warns with Xcode instructions when there is no project.yml", async () => {
      copyFixture("xcodegen-no-frameworks-build-phase");
      rmSync(path.join(projectDir, "project.yml"));

      const output = await runWizard();

      expect(output).toContain(NOT_LINKED_WARNING);
      expect(output).toContain("File > Add Package Dependencies…");
      expect(output).toContain("https://github.com/getsentry/sentry-cocoa");
      expect(output).not.toContain("project.yml");
      expect(output).not.toContain("postBuildScripts:");
      expect(output).toContain("Sentry setup is incomplete");
      expect(output).not.toContain(SUCCESS_MESSAGE);
    });
  });

  it("warns that XcodeGen drops the changes when the package is linked", async () => {
    copyFixture("xcodegen-frameworks-build-phase");

    const output = await runWizard();

    expect(output).toContain(XCODEGEN_DROPS_CHANGES_WARNING);
    expectXcodeGenYaml(output);
    expect(output).not.toContain(NOT_LINKED_WARNING);
    expect(output).not.toContain("Sentry setup is incomplete");
    expect(output).toContain(SUCCESS_MESSAGE);
    expect(setTag).toHaveBeenCalledWith("spm-package-linked", true);
  });

  it("reports success when the package is linked", async () => {
    copyFixture("spm-swiftui-single-target");

    const output = await runWizard();

    expect(output).toContain(SUCCESS_MESSAGE);
    expect(output).not.toContain(NOT_LINKED_WARNING);
    expect(output).not.toContain("project.yml");
    expect(output).not.toContain("postBuildScripts:");
    expect(setTag).toHaveBeenCalledWith("spm-package-linked", true);
    expect(mainAppSource()).toContain("import Sentry");
  });

  describe("feature questions", () => {
    const PROFILING_SKIPPED =
      "Profiling: no (it only runs during traces, so it needs Tracing)";

    beforeEach(() => {
      copyFixture("spm-swiftui-single-target");
    });

    /** Answer the asked questions with `answers`, keyed by flag; return the flags asked, in order. */
    function answerQuestions(
      answers: Partial<
        Record<"tracing" | "logs" | "profiling" | "replay", boolean>
      >,
    ): string[] {
      const asked: string[] = [];
      vi.spyOn(terminal, "select").mockImplementation(({ message }) => {
        const flag = (["tracing", "logs", "profiling", "replay"] as const).find(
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

      const output = await runWizard();

      expect(asked).toEqual([]);
      expect(output).toContain(PROFILING_SKIPPED);
      expect(mainAppSource()).not.toContain("tracesSampleRate");
      expect(mainAppSource()).not.toContain("configureProfiling");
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

      const output = await runWizard();

      expect(output).not.toContain(PROFILING_SKIPPED);
      expect(mainAppSource()).toContain("options.tracesSampleRate = 1.0");
      expect(mainAppSource()).not.toContain("configureProfiling");
      expect(mainAppSource()).not.toContain(
        "#if !(os(watchOS) || os(tvOS) || os(visionOS))",
      );
      expect(setTag).toHaveBeenCalledWith("enable-tracing", true);
      expect(setTag).toHaveBeenCalledWith("enable-profiling", false);
    });

    it("asks Profiling after Tracing is yes and Replay last when no flags are given", async () => {
      setWizardAnswers({});
      const asked = answerQuestions({});

      await runWizard();

      expect(asked).toEqual(["tracing", "logs", "profiling", "replay"]);
      // Yes to everything sets up every feature.
      expect(mainAppSource()).toContain("options.tracesSampleRate = 1.0");
      expect(mainAppSource()).toContain("options.configureProfiling");
      expect(mainAppSource()).toContain("options.enableLogs = true");
      expect(mainAppSource()).toContain(
        "options.sessionReplay.sessionSampleRate = 0.1",
      );
      expect(mainAppSource()).toContain(
        "options.sessionReplay.onErrorSampleRate = 1.0",
      );
      expect(setTag).toHaveBeenCalledWith("enable-tracing", true);
      expect(setTag).toHaveBeenCalledWith("enable-profiling", true);
      expect(setTag).toHaveBeenCalledWith("enable-logs", true);
      expect(setTag).toHaveBeenCalledWith("enable-session-replay", true);
    });

    it("doesn't ask Profiling when Tracing is answered no, but still asks Replay", async () => {
      setWizardAnswers({});
      const asked = answerQuestions({ tracing: false });

      const output = await runWizard();

      expect(asked).toEqual(["tracing", "logs", "replay"]);
      expect(output).toContain(PROFILING_SKIPPED);
      expect(mainAppSource()).not.toContain("tracesSampleRate");
      expect(mainAppSource()).not.toContain("configureProfiling");
      expect(mainAppSource()).toContain(
        "options.sessionReplay.sessionSampleRate = 0.1",
      );
      expect(setTag).toHaveBeenCalledWith("enable-session-replay", true);
    });

    it("--no-replay writes no Replay lines", async () => {
      setWizardAnswers({ replay: false });
      const asked = answerQuestions({});

      await runWizard();

      expect(asked).toEqual(["tracing", "logs", "profiling"]);
      expect(mainAppSource()).not.toContain("sessionReplay");
      expect(mainAppSource()).not.toContain("#if os(iOS) || os(tvOS)");
      // The other answers still go in.
      expect(mainAppSource()).toContain("options.configureProfiling");
      expect(setTag).toHaveBeenCalledWith("enable-session-replay", false);
    });

    it("--no-tracing --replay writes Replay without asking", async () => {
      setWizardAnswers({ logs: false, tracing: false, replay: true });
      const asked = answerQuestions({});

      await runWizard();

      expect(asked).toEqual([]);
      expect(mainAppSource()).toContain("#if os(iOS) || os(tvOS)\n");
      // Replay on visionOS needs sentry-cocoa 9.28.0, so the snippet leaves it out.
      expect(mainAppSource()).not.toContain("visionOS");
      expect(mainAppSource()).toContain(
        "options.sessionReplay.sessionSampleRate = 0.1",
      );
      expect(mainAppSource()).not.toContain("tracesSampleRate");
      expect(setTag).toHaveBeenCalledWith("enable-session-replay", true);
    });
  });
});
