/**
 * `sentry wizard --json`: the wizard's output as records, a question nothing
 * answered as a `question` record that stops the run, and the `result`
 * record every run ends with.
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

import { WizardExitError } from "../../../../src/lib/errors.js";
import { setWizardAnswers } from "../../../../src/lib/wizard/utils/answers.js";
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
import type { WizardRecord } from "../../../../src/output-schemas/wizard.js";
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
 * Run `run` with records on, from `cwd` (the test directory by default), and
 * return its records and what it threw.
 */
async function record(run: () => Promise<void>, cwd = dir) {
  const records: WizardRecord[] = [];
  const thrown = await recordWizardRun((r) => records.push(r), cwd, run).then(
    () => undefined,
    (error: unknown) => error,
  );
  return { records, thrown };
}

describe("sentry wizard --json", () => {
  it("writes the wizard's output as records, without colors, and nothing to stdout", async () => {
    const write = vi.spyOn(process.stdout, "write");

    const { records, thrown } = await record(async () => {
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
    expect(records).toEqual([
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
      {
        type: "result",
        outcome: "success",
        exitCode: 0,
        integration: "nextjs",
        org: "my-org",
        project: "my-project",
        packages: [{ name: "@sentry/nextjs", packageManager: "npm" }],
        files: "unknown",
      },
    ]);
    expect(write).not.toHaveBeenCalled();
    expect(mocks.intro).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.spinner).not.toHaveBeenCalled();
  });

  it("writes a spinner stopped with the failed code as an error log", async () => {
    const { records } = await record(async () => {
      const spinner = clack.spinner();
      spinner.start("Installing @sentry/nextjs with NPM.");
      spinner.stop("Installation failed.", 2);
    });

    expect(records).toContainEqual({
      type: "log",
      level: "error",
      message: "Installation failed.",
    });
  });

  it("writes an unanswered question as a record and stops with exit code 1, without asking", async () => {
    const pnpm = { name: "pnpm" };
    const { records, thrown } = await record(async () => {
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
    expect(records).toEqual([
      {
        type: "question",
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
      {
        type: "result",
        outcome: "needs-answer",
        exitCode: 1,
        packages: [],
        files: "unknown",
      },
    ]);
  });

  it("names the answer a question takes as --answers does, whatever the prompt", async () => {
    const { records } = await record(async () => {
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

    expect(records[0]).toMatchObject({
      type: "question",
      answer: "boolean",
      options: [
        { value: true, label: "Yes" },
        { value: false, label: "No" },
      ],
      default: false,
      hint: "pass --reduce-pii or --no-reduce-pii",
    });
  });

  it("logs a given answer as a record and goes on", async () => {
    setWizardAnswers({ tracing: true });

    const { records } = await record(async () => {
      await expect(
        clack.confirm({ id: "tracing", message: "Enable tracing?" }),
      ).resolves.toBe(true);
    });

    expect(records[0]).toEqual({
      type: "log",
      level: "info",
      message: "Tracing: yes (--tracing)",
    });
    expect(records[1]).toMatchObject({ type: "result", outcome: "success" });
  });

  it("logs the follow-up of a step only a person can do, even at a terminal", async () => {
    vi.spyOn(terminal, "attached").mockReturnValue(true);

    const { records } = await record(async () => {
      await clack.atTerminal.confirm({
        message: "Did you paste the snippet?",
        followUp: "Paste the snippet into your layout.",
      });
    });

    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(records[0]).toEqual({
      type: "log",
      level: "warn",
      message: "Follow-up: Paste the snippet into your layout.",
    });
  });

  it("ends with an error result and throws what the run threw", async () => {
    const error = new Error("boom");

    const { records, thrown } = await record(() => Promise.reject(error));

    expect(thrown).toBe(error);
    expect(records).toEqual([
      {
        type: "result",
        outcome: "error",
        exitCode: 1,
        packages: [],
        files: "unknown",
      },
    ]);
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

    const { records } = await record(async () => {
      writeFileSync(join(dir, "changed.js"), "c\n");
      writeFileSync(join(dir, "dirty.js"), "c\n");
      writeFileSync(join(dir, "sentry.server.config.js"), "c\n");
    });

    expect(records.at(-1)).toMatchObject({
      type: "result",
      files: ["changed.js", "dirty.js", "sentry.server.config.js"],
    });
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

    const { records } = await record(async () => {
      writeFileSync(join(app, "dirty.js"), "c\n");
    }, app);

    expect(records.at(-1)).toMatchObject({
      type: "result",
      files: ["app/dirty.js"],
    });
  });
});
