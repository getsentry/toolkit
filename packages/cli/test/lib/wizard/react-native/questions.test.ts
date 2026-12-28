import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runReactNativeWizardWithTelemetry } from "../../../../src/lib/wizard/react-native/react-native-wizard.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";
import {
  answerFlagQuestion,
  setWizardAnswers,
  type WizardAnswerFlag,
  type WizardAnswers,
} from "../../../../src/lib/wizard/utils/answers.js";
import { getOrAskForProjectData } from "../../../../src/lib/wizard/utils/clack/index.js";
import { terminal } from "../../../../src/lib/wizard/utils/clack/prompts.js";
import { DEFAULT_REPLAY_SAMPLE_RATES } from "../../../../src/lib/wizard/utils/replay-sample-rates.js";

vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual<object>(
    "../../../../src/lib/wizard/utils/clack/index.js",
  )),
  confirmContinueIfNoOrDirtyGitRepo: vi.fn(),
  getPackageDotJson: vi.fn().mockResolvedValue({
    dependencies: {
      "react-native": "0.76.0",
      "@sentry/react-native": "7.0.0",
    },
  }),
  ensurePackageIsInstalled: vi.fn(),
  installPackage: vi.fn(),
  getOrAskForProjectData: vi.fn(),
  runPrettierIfInstalled: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/react-native/metro.js", () => ({
  patchMetroWithSentryConfig: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/clack/mcp-config.js", () => ({
  offerProjectScopedMcpConfig: vi.fn(),
}));

/** The questions these tests answer, in the order `--help` lists them. */
const QUESTIONS = [
  "tracing",
  "replay",
  "logs",
  "profiling",
  "feedback",
] as const satisfies readonly WizardAnswerFlag[];
type Question = (typeof QUESTIONS)[number];

const PROFILING_SKIPPED =
  "Profiling: no (it only runs during traces, so it needs Tracing)";

describe("runReactNativeWizardWithTelemetry questions", () => {
  const originalCwd = process.cwd();
  let projectDir: string;
  let setTag: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    setTag = vi.spyOn(Sentry, "setTag");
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
    // Answers "Have you successfully sent a test event?" at the end, which a
    // run asks only when stdin is a terminal.
    vi.spyOn(terminal, "confirm").mockResolvedValue(true);
    // An App.js for Sentry.init, and no ios/ or android/ folder, so the run
    // patches no native files.
    projectDir = mkdtempSync(path.join(tmpdir(), "rn-wizard-questions-"));
    writeFileSync(
      path.join(projectDir, "App.js"),
      "import React from 'react';\n\nexport default function App() {\n  return null;\n}\n",
    );
    process.chdir(projectDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(projectDir, { recursive: true, force: true });
    setWizardAnswers({});
    vi.restoreAllMocks();
  });

  /** Answer the asked questions with `answers` (yes when unset); return the flags asked, in order. */
  function answerQuestions(answers: Partial<Record<Question, boolean>>) {
    const asked: Question[] = [];
    vi.spyOn(terminal, "select").mockImplementation(({ message }) => {
      const flag = QUESTIONS.find(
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

  async function run(flags: WizardAnswers = {}): Promise<void> {
    setWizardAnswers(flags);
    await runReactNativeWizardWithTelemetry({ telemetryEnabled: false });
  }

  /** The `App.js` the run wrote. */
  function appJs(): string {
    return readFileSync(path.join(projectDir, "App.js"), "utf-8");
  }

  /** What the run wrote to stdout. */
  function output(): string {
    return vi
      .mocked(process.stdout.write)
      .mock.calls.map(([chunk]) => String(chunk))
      .join("");
  }

  it("asks Tracing, Profiling, Logs, Session Replay, then User Feedback Widget when no flags are given", async () => {
    const asked = answerQuestions({});

    await run();

    expect(asked).toEqual([
      "tracing",
      "profiling",
      "logs",
      "replay",
      "feedback",
    ]);
    // Yes to everything gives today's setup plus profiling.
    expect(appJs()).toContain("tracesSampleRate: 1.0,");
    expect(appJs()).toContain("profilesSampleRate: 1.0,");
    expect(appJs()).toContain("enableLogs: true,");
    expect(appJs()).toContain(
      "integrations: [Sentry.mobileReplayIntegration(), Sentry.feedbackIntegration()],",
    );
    expect(appJs()).toContain("export default Sentry.wrap(");
    expect(setTag).toHaveBeenCalledWith("enable-profiling", true);
    expect(setTag).toHaveBeenCalledWith("enable-feedback-widget", true);
  });

  it("offers Yes first for the User Feedback Widget, as the confirm it replaces did", async () => {
    const select = vi.spyOn(terminal, "select").mockResolvedValue(true);

    await run({ tracing: true, profiling: true, logs: true, replay: true });

    expect(select).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledWith(
      expect.objectContaining({
        message: answerFlagQuestion("feedback"),
        initialValue: true,
      }),
    );
  });

  it.each([
    { flags: "--no-tracing", answers: { tracing: false } },
    {
      flags: "--no-tracing --profiling",
      answers: { tracing: false, profiling: true },
    },
  ])("$flags skips the Profiling question", async ({ answers }) => {
    const asked = answerQuestions({});

    await run(answers);

    expect(asked).toEqual(["logs", "replay", "feedback"]);
    expect(output()).toContain(PROFILING_SKIPPED);
    expect(appJs()).toContain("Sentry.init(");
    expect(appJs()).not.toContain("tracesSampleRate");
    expect(appJs()).not.toContain("profilesSampleRate");
    expect(setTag).toHaveBeenCalledWith("enable-profiling", false);
  });

  it("doesn't ask Profiling when Tracing is answered no", async () => {
    const asked = answerQuestions({ tracing: false });

    await run();

    expect(asked).toEqual(["tracing", "logs", "replay", "feedback"]);
    expect(output()).toContain(PROFILING_SKIPPED);
  });

  it("--tracing --no-profiling sets up tracing without profiling", async () => {
    answerQuestions({});

    await run({ tracing: true, profiling: false });

    expect(output()).not.toContain(PROFILING_SKIPPED);
    expect(appJs()).toContain("tracesSampleRate: 1.0,");
    expect(appJs()).not.toContain("profilesSampleRate");
    expect(setTag).toHaveBeenCalledWith("enable-profiling", false);
  });

  it.each([
    { flag: "--feedback", answer: true },
    { flag: "--no-feedback", answer: false },
  ])(
    "$flag answers the User Feedback Widget question without a prompt",
    async ({ flag, answer }) => {
      const asked = answerQuestions({});

      await run({ feedback: answer });

      expect(asked).not.toContain("feedback");
      expect(output()).toContain(
        `User Feedback Widget: ${answer ? "yes" : "no"} (${flag})`,
      );
      expect(appJs().includes("Sentry.feedbackIntegration()")).toBe(answer);
      expect(setTag).toHaveBeenCalledWith("enable-feedback-widget", answer);
    },
  );
});
