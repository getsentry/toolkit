/**
 * `sentry wizard --json`: the wizard collects its output instead of writing
 * it to the terminal, never asks a question, and ends with one object.
 *
 * {@link recordWizardRun} turns this on for one run. While it is on, the
 * `clack` object of `clack/prompts.ts` hands each log line, step and snippet
 * to {@link wizardRecordSink}, and an unanswered question to
 * {@link stopAtQuestion}. The object says how the run ended, what was set
 * up, the packages installed, the files changed (from `git status` before
 * and after the run), the question it stopped at, how to run again, and
 * the messages.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getExitCode, WizardExitError } from "../../errors.js";
import { givenAnswers } from "./answers.js";
import {
  getUncommittedOrUntrackedFilePaths,
  getWorkTreePrefix,
} from "../../git.js";
import type {
  WizardMessage,
  WizardOutput,
  WizardQuestion,
} from "../../../output-schemas/wizard.js";

/** What a run did, for its output. */
type RunFacts = Pick<
  WizardOutput,
  "integration" | "org" | "project" | "packages" | "question"
>;

let sink: ((message: WizardMessage) => void) | undefined;
let facts: RunFacts = { packages: [] };

/** Where messages go while `--json` is on; `undefined` writes for a person. */
export function wizardRecordSink():
  | ((message: WizardMessage) => void)
  | undefined {
  return sink;
}

/** Note the integration the run sets up. */
export function noteIntegration(integration: string): void {
  facts.integration = integration;
}

/** Note the org and project the run sets up. */
export function noteProject(org: string, project: string): void {
  facts.org = org;
  facts.project = project;
}

/** Note a package the run installed or updated. */
export function noteInstalledPackage(
  name: string,
  packageManager: string,
): void {
  facts.packages.push({ name, packageManager });
}

/**
 * The answers that make a run after a stopped one keep what that one did:
 * continue with the files it changed (`force`), and keep the packages it
 * installed (`update-packages`) and the Sentry config it wrote
 * (`modify-config`, asked only of a file that already has Sentry in it).
 */
const RERUN_ANSWERS = {
  force: true,
  "update-packages": false,
  "modify-config": false,
} as const;

/**
 * How to run again after `question` stopped the run: the target that reuses
 * its project, and the answers it was given on top of {@link RERUN_ANSWERS}.
 */
function rerunAfter(done: Omit<RunFacts, "question">): WizardOutput["rerun"] {
  return {
    ...(done.org && done.project && { target: `${done.org}/${done.project}` }),
    answers: { ...RERUN_ANSWERS, ...givenAnswers() },
  };
}

/** Note a question nothing answered, and stop the run with exit code 1. */
export function stopAtQuestion(question: WizardQuestion): never {
  facts.question = question;
  throw new WizardExitError(1);
}

/**
 * Each changed or untracked path that `git status` lists, with a hash of
 * its content, or `undefined` outside a git work tree. A path changed
 * before the run counts again only when the run changed its content.
 */
function gitChanges(cwd: string): Map<string, string> | undefined {
  const prefix = getWorkTreePrefix(cwd);
  if (prefix === undefined) {
    return;
  }
  const root = join(
    cwd,
    ...prefix
      .split("/")
      .filter(Boolean)
      .map(() => ".."),
  );
  return new Map(
    getUncommittedOrUntrackedFilePaths(cwd).map((path) => {
      let content: string;
      try {
        content = createHash("sha1")
          .update(readFileSync(join(root, path)))
          .digest("hex");
      } catch {
        // Deleted, or an untracked directory, which git lists as `dir/`.
        content = "";
      }
      return [path, content];
    }),
  );
}

/** The paths whose entry differs between two {@link gitChanges}. */
function changedPaths(
  before: Map<string, string>,
  after: Map<string, string>,
): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths]
    .filter((path) => before.get(path) !== after.get(path))
    .sort();
}

/** The outcome and exit code of a run, from what it threw, if anything. */
function ending(
  failed: boolean,
  error: unknown,
  unanswered: boolean,
): Pick<WizardOutput, "outcome" | "exitCode"> {
  if (!failed) {
    return { outcome: "success", exitCode: 0 };
  }
  if (!(error instanceof WizardExitError)) {
    return { outcome: "error", exitCode: getExitCode(error) };
  }
  if (unanswered) {
    return { outcome: "needs-answer", exitCode: error.exitCode };
  }
  return {
    outcome: error.exitCode === 0 ? "cancelled" : "aborted",
    exitCode: error.exitCode,
  };
}

/** How a run under `--json` went: its output, and what it threw, if it threw. */
export type WizardRun =
  | { output: WizardOutput; failed: false }
  | { output: WizardOutput; failed: true; error: unknown };

/**
 * Run `run` with the wizard's output collected, and describe how it went,
 * however it ended.
 *
 * @param cwd - The project directory, for the changed files
 */
export async function recordWizardRun(
  cwd: string,
  run: () => Promise<void>,
): Promise<WizardRun> {
  const before = gitChanges(cwd);
  facts = { packages: [] };
  const messages: WizardMessage[] = [];
  sink = (message) => messages.push(message);
  let failed = false;
  let error: unknown;
  try {
    await run();
  } catch (thrown) {
    failed = true;
    error = thrown;
  } finally {
    sink = undefined;
  }
  const after = before && gitChanges(cwd);
  const { question, ...done } = facts;
  const output: WizardOutput = {
    ...ending(failed, error, question !== undefined),
    ...done,
    files: before && after ? changedPaths(before, after) : null,
    ...(question && { question, rerun: rerunAfter(done) }),
    messages,
  };
  return failed ? { output, failed, error } : { output, failed };
}
