/**
 * `sentry wizard --json`: the wizard writes records instead of its terminal
 * output, and never asks a question.
 *
 * {@link recordWizardRun} turns the records on for one run. While they are
 * on, the `clack` object of `clack/prompts.ts` hands each log line, step,
 * snippet and unanswered question to {@link wizardRecordSink}, and the run
 * ends with a `result` record: what was set up, the packages installed, and
 * the files changed, from `git status` before and after the run.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WizardExitError } from "../../errors.js";
import {
  getUncommittedOrUntrackedFilePaths,
  getWorkTreePrefix,
} from "../../git.js";
import type {
  WizardQuestionRecord,
  WizardRecord,
  WizardResultRecord,
} from "../../../output-schemas/wizard.js";

/** What a run did, for its `result` record. */
type RunFacts = {
  integration?: string;
  org?: string;
  project?: string;
  packages: { name: string; packageManager: string }[];
  /** The question the run stopped at, when nothing answered it */
  unanswered?: string;
};

let sink: ((record: WizardRecord) => void) | undefined;
let facts: RunFacts = { packages: [] };

/** Where records go while `--json` is on; `undefined` writes for a person. */
export function wizardRecordSink():
  | ((record: WizardRecord) => void)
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
 * Write the `question` record of a question nothing answered, and stop the
 * run with exit code 1.
 */
export function stopAtQuestion(record: WizardQuestionRecord): never {
  sink?.(record);
  facts.unanswered = record.id;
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
  unanswered: string | undefined,
): Pick<WizardResultRecord, "outcome" | "exitCode"> {
  if (!failed) {
    return { outcome: "success", exitCode: 0 };
  }
  if (!(error instanceof WizardExitError)) {
    return { outcome: "error", exitCode: 1 };
  }
  if (unanswered !== undefined) {
    return { outcome: "needs-answer", exitCode: error.exitCode };
  }
  return {
    outcome: error.exitCode === 0 ? "cancelled" : "aborted",
    exitCode: error.exitCode,
  };
}

/**
 * Run `run` with records on, pushing each one to `push`, and end with the
 * `result` record, however the run ends. Throws what `run` threw.
 *
 * @param cwd - The project directory, for the changed files
 */
export async function recordWizardRun(
  push: (record: WizardRecord) => void,
  cwd: string,
  run: () => Promise<void>,
): Promise<void> {
  const before = gitChanges(cwd);
  sink = push;
  facts = { packages: [] };
  let failed = false;
  let failure: unknown;
  try {
    await run();
  } catch (error) {
    failed = true;
    failure = error;
    throw error;
  } finally {
    sink = undefined;
    const after = before && gitChanges(cwd);
    const { unanswered, ...done } = facts;
    push({
      type: "result",
      ...ending(failed, failure, unanswered),
      ...done,
      files: before && after ? changedPaths(before, after) : "unknown",
    });
  }
}
