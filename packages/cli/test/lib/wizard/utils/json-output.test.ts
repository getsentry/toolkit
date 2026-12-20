/**
 * `sentry wizard --json`: the one object every run ends with, holding the
 * wizard's output as messages and the question nothing answered, which
 * stops the run.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import chalk from "chalk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  select: vi.fn(),
  info: vi.fn(),
  intro: vi.fn(),
  spinner: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
  confirm: mocks.confirm,
  select: mocks.select,
  intro: mocks.intro,
  spinner: mocks.spinner,
  log: { info: mocks.info },
}));

import {
  getExitCode,
  ValidationError,
  WizardExitError,
} from "../../../../src/lib/errors.js";
import {
  parseWizardAnswers,
  setWizardAnswers,
} from "../../../../src/lib/wizard/utils/answers.js";
import {
  clack,
  terminal,
} from "../../../../src/lib/wizard/utils/clack/prompts.js";
import {
  noteInstalledPackage,
  noteIntegration,
  noteProject,
  recordWizardRun,
} from "../../../../src/lib/wizard/utils/json-output.js";
import { runGit } from "../../../helpers.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wizard-json-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  setWizardAnswers({});
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

/**
 * Run `run` with the output collected, from `cwd` (the test directory by
 * default), and return its output and what it threw.
 */
async function record(run: () => Promise<void>, cwd = dir) {
  const outcome = await recordWizardRun(cwd, run);
  return {
    output: outcome.output,
    thrown: outcome.failed ? outcome.error : undefined,
  };
}

describe("sentry wizard --json", () => {
  it("collects the wizard's output as messages, without colors, and writes nothing to stdout", async () => {
    const write = vi.spyOn(process.stdout, "write");

    const { output, thrown } = await record(async () => {
      clack.intro(chalk.inverse(" Sentry Next.js Wizard "));
      clack.log.info(`Found ${chalk.cyan("next.config.js")}`);
      clack.log.step("Configuring the SDK");
      clack.note("Add this to your layout", "Next steps");
      clack.rawOutput("");
      clack.rawOutput("<SentryProvider />");
      const spinner = clack.spinner();
      spinner.start("Installing @sentry/nextjs with NPM.");
      spinner.stop("Installed @sentry/nextjs with NPM.");
      noteIntegration("nextjs");
      noteProject("my-org", "my-project");
      noteInstalledPackage("@sentry/nextjs", "npm");
    });

    expect(thrown).toBeUndefined();
    expect(output).toEqual({
      outcome: "success",
      exitCode: 0,
      integration: "nextjs",
      org: "my-org",
      project: "my-project",
      packages: [{ name: "@sentry/nextjs", packageManager: "npm" }],
      files: null,
      messages: [
        { type: "step", message: "Sentry Next.js Wizard" },
        { type: "log", level: "info", message: "Found next.config.js" },
        { type: "step", message: "Configuring the SDK" },
        {
          type: "log",
          level: "info",
          message: "Add this to your layout",
          title: "Next steps",
        },
        { type: "snippet", text: "<SentryProvider />" },
        { type: "step", message: "Installing @sentry/nextjs with NPM." },
        {
          type: "log",
          level: "success",
          message: "Installed @sentry/nextjs with NPM.",
        },
      ],
    });
    expect(write).not.toHaveBeenCalled();
    expect(mocks.intro).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.spinner).not.toHaveBeenCalled();
  });

  it("adds a spinner stopped with the failed code as an error log", async () => {
    const { output } = await record(async () => {
      const spinner = clack.spinner();
      spinner.start("Installing @sentry/nextjs with NPM.");
      spinner.stop("Installation failed.", 2);
    });

    expect(output.messages).toContainEqual({
      type: "log",
      level: "error",
      message: "Installation failed.",
    });
  });

  it("puts an unanswered question in the output and stops with exit code 1, without asking", async () => {
    const pnpm = { name: "pnpm" };
    const { output, thrown } = await record(async () => {
      clack.log.info("Found package.json");
      await clack.select({
        id: "package-manager",
        message: `Please select your ${chalk.bold("package manager")}.`,
        options: [
          { value: { name: "npm" }, label: "NPM" },
          { value: pnpm, label: "PNPM" },
        ],
        initialValue: pnpm,
      });
      clack.log.info("never reached");
    });

    expect(thrown).toBeInstanceOf(WizardExitError);
    expect((thrown as WizardExitError).exitCode).toBe(1);
    expect(mocks.select).not.toHaveBeenCalled();
    expect(output).toEqual({
      outcome: "needs-answer",
      exitCode: 1,
      packages: [],
      files: null,
      question: {
        id: "package-manager",
        answer: "choice",
        message: "Please select your package manager.",
        options: [
          { value: "NPM", label: "NPM" },
          { value: "PNPM", label: "PNPM" },
        ],
        default: "PNPM",
        hint: 'answer "package-manager" in an --answers file',
      },
      rerun: {
        answers: {
          force: true,
          "update-packages": false,
          "modify-config": false,
        },
      },
      messages: [{ type: "log", level: "info", message: "Found package.json" }],
    });
  });

  it("says how to run again: the project it set up and the answers it was given", async () => {
    setWizardAnswers({ tracing: true }, { "modify-config": true, logs: false });

    const { output } = await record(async () => {
      noteProject("my-org", "new-project");
      await clack.confirm({ id: "tunnel-route", message: "Tunnel?" });
    });

    expect(output.rerun).toEqual({
      target: "my-org/new-project",
      answers: {
        force: true,
        "update-packages": false,
        "modify-config": true,
        logs: false,
        tracing: true,
      },
    });
    // What --answers - reads back.
    expect(parseWizardAnswers(JSON.stringify(output.rerun?.answers))).toEqual(
      output.rerun?.answers,
    );
  });

  it("says nothing about running again when no question stopped the run", async () => {
    const { output } = await record(async () => {
      noteProject("my-org", "my-project");
    });

    expect(output).not.toHaveProperty("rerun");
  });

  it("names the answer a question takes as --answers does, whatever the prompt", async () => {
    const { output } = await record(async () => {
      await clack.select({
        id: "reduce-pii",
        message: "Reduce PII?",
        options: [
          { value: true, label: "Yes" },
          { value: false, label: "No" },
        ],
        initialValue: false,
      });
    });

    expect(output.question).toMatchObject({
      answer: "boolean",
      options: [
        { value: true, label: "Yes" },
        { value: false, label: "No" },
      ],
      default: false,
      hint: "pass --reduce-pii or --no-reduce-pii",
    });
  });

  it("logs a given answer as a message and goes on", async () => {
    setWizardAnswers({ tracing: true });

    const { output } = await record(async () => {
      await expect(
        clack.confirm({ id: "tracing", message: "Enable tracing?" }),
      ).resolves.toBe(true);
    });

    expect(output).toMatchObject({
      outcome: "success",
      messages: [
        { type: "log", level: "info", message: "Tracing: yes (--tracing)" },
      ],
    });
    expect(output).not.toHaveProperty("question");
  });

  it("logs the follow-up of a step only a person can do, even at a terminal", async () => {
    vi.spyOn(terminal, "attached").mockReturnValue(true);

    const { output } = await record(async () => {
      await clack.atTerminal.confirm({
        message: "Did you paste the snippet?",
        followUp: "Paste the snippet into your layout.",
      });
    });

    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(output.messages).toEqual([
      {
        type: "log",
        level: "warn",
        message: "Follow-up: Paste the snippet into your layout.",
      },
    ]);
  });

  it("ends with an error outcome and returns what the run threw", async () => {
    const error = new Error("boom");

    const { output, thrown } = await record(() => Promise.reject(error));

    expect(thrown).toBe(error);
    expect(output).toEqual({
      outcome: "error",
      exitCode: 1,
      packages: [],
      files: null,
      messages: [],
    });
  });

  it("gives the exit code the CLI exits with for a CLI error", async () => {
    const error = new ValidationError("`tracing` takes true or false.");

    const { output, thrown } = await record(() => Promise.reject(error));

    expect(thrown).toBe(error);
    expect(output).toMatchObject({
      outcome: "error",
      exitCode: getExitCode(error),
    });
    expect(output.exitCode).not.toBe(1);
  });

  it("lists the files the run changed, from git status before and after", async () => {
    const git = (...args: string[]) => runGit(dir, args);
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    for (const name of ["changed.js", "dirty.js", "left-dirty.js"]) {
      writeFileSync(join(dir, name), "a\n");
    }
    git("add", "--all");
    git("commit", "--quiet", "-m", "Initial");
    // Uncommitted before the run.
    writeFileSync(join(dir, "dirty.js"), "b\n");
    writeFileSync(join(dir, "left-dirty.js"), "b\n");

    const { output } = await record(async () => {
      writeFileSync(join(dir, "changed.js"), "c\n");
      writeFileSync(join(dir, "dirty.js"), "c\n");
      writeFileSync(join(dir, "sentry.server.config.js"), "c\n");
    });

    expect(output.files).toEqual([
      "changed.js",
      "dirty.js",
      "sentry.server.config.js",
    ]);
  });

  it("lists the files changed from a subdirectory, relative to the repository root", async () => {
    const git = (...args: string[]) => runGit(dir, args);
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    const app = join(dir, "app");
    mkdirSync(app);
    writeFileSync(join(app, "dirty.js"), "a\n");
    git("add", "--all");
    git("commit", "--quiet", "-m", "Initial");
    // Uncommitted before the run, and changed again by it.
    writeFileSync(join(app, "dirty.js"), "b\n");

    const { output } = await record(async () => {
      writeFileSync(join(app, "dirty.js"), "c\n");
    }, app);

    expect(output.files).toEqual(["app/dirty.js"]);
  });
});
