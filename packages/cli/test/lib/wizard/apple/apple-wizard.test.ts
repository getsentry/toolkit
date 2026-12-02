import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAppleWizard } from "../../../../src/lib/wizard/apple/apple-wizard.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";
import {
  answerFlagQuestion,
  setWizardAnswers,
} from "../../../../src/lib/wizard/utils/answers.js";
import { getOrAskForProjectData } from "../../../../src/lib/wizard/utils/clack/index.js";
import { clack } from "../../../../src/lib/wizard/utils/clack/prompts.js";
import type { WizardProjectData } from "../../../../src/lib/wizard/utils/project-data.js";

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

describe("runAppleWizard", () => {
  let projectDir: string;
  let setTag: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    setTag = vi.spyOn(Sentry, "setTag");
    vi.mocked(getOrAskForProjectData).mockResolvedValue(PROJECT_DATA);
    projectDir = mkdtempSync(path.join(tmpdir(), "apple-wizard-test-"));
    setWizardAnswers({ logs: false, tracing: true, profiling: true });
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
      expect(output).toContain("project.yml");
      expect(output).toContain(
        "url: https://github.com/getsentry/sentry-cocoa",
      );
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
      expect(output).toContain("Sentry setup is incomplete");
      expect(output).not.toContain(SUCCESS_MESSAGE);
    });
  });

  it("reports success when the package is linked", async () => {
    copyFixture("spm-swiftui-single-target");

    const output = await runWizard();

    expect(output).toContain(SUCCESS_MESSAGE);
    expect(output).not.toContain(NOT_LINKED_WARNING);
    expect(setTag).toHaveBeenCalledWith("spm-package-linked", true);
    expect(mainAppSource()).toContain("import Sentry");
  });

  describe("tracing and profiling questions", () => {
    const PROFILING_SKIPPED =
      "Profiling: no (it only runs during traces, so it needs Tracing)";

    beforeEach(() => {
      copyFixture("spm-swiftui-single-target");
    });

    /** Answer the asked questions with `answers`, keyed by flag; return the flags asked, in order. */
    function answerQuestions(
      answers: Partial<Record<"tracing" | "logs" | "profiling", boolean>>,
    ): string[] {
      const asked: string[] = [];
      vi.spyOn(clack, "select").mockImplementation(({ message }) => {
        const flag = (["tracing", "logs", "profiling"] as const).find(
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
      { flags: "--no-tracing", answers: { logs: false, tracing: false } },
      {
        flags: "--no-tracing --profiling",
        answers: { logs: false, tracing: false, profiling: true },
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
      setWizardAnswers({ logs: false, tracing: true, profiling: false });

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

    it("asks Profiling after Tracing is yes when no flags are given", async () => {
      setWizardAnswers({});
      const asked = answerQuestions({});

      await runWizard();

      expect(asked).toEqual(["tracing", "logs", "profiling"]);
      // Yes to everything gives today's setup.
      expect(mainAppSource()).toContain("options.tracesSampleRate = 1.0");
      expect(mainAppSource()).toContain("options.configureProfiling");
      expect(mainAppSource()).toContain("options.enableLogs = true");
      expect(setTag).toHaveBeenCalledWith("enable-tracing", true);
      expect(setTag).toHaveBeenCalledWith("enable-profiling", true);
      expect(setTag).toHaveBeenCalledWith("enable-logs", true);
    });

    it("doesn't ask Profiling when Tracing is answered no", async () => {
      setWizardAnswers({});
      const asked = answerQuestions({ tracing: false });

      const output = await runWizard();

      expect(asked).toEqual(["tracing", "logs"]);
      expect(output).toContain(PROFILING_SKIPPED);
      expect(mainAppSource()).not.toContain("tracesSampleRate");
      expect(mainAppSource()).not.toContain("configureProfiling");
    });
  });
});
