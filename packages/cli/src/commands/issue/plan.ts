/**
 * sentry issue plan
 *
 * Generate a solution plan for a Sentry issue using Seer AI.
 * Automatically runs root cause analysis if not already done.
 */

import { isatty } from "node:tty";
import { text } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { triggerSolutionPlanning } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ApiError, CliError, SeerError } from "../../lib/errors.js";
import { renderMarkdown } from "../../lib/formatters/markdown.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { issueArgumentInHint } from "../../lib/issue-arguments.js";
import {
  formatSolution,
  handleSeerApiError,
} from "../../lib/formatters/seer.js";
import {
  applyFreshFlag,
  FRESH_ALIASES,
  FRESH_FLAG,
} from "../../lib/list-command.js";
import { logger } from "../../lib/logger.js";
import { prompt } from "../../lib/prompt.js";
import {
  type AutofixState,
  type CodeChange,
  extractCodeChanges,
  extractExaminedFiles,
  extractNoSolutionReason,
  extractPullRequests,
  extractRootCauses,
  extractSingleRunStop,
  extractSolution,
  isSingleRun,
  isTerminalStatus,
  requireAutofixRunId,
  type PullRequestLink,
  type SingleRunStop,
  type SolutionArtifact,
} from "../../types/seer.js";
import {
  ISSUE_FORMATS_HELP,
  type IssueTarget,
  issuePositional,
  requireIssueArgument,
} from "./positional.js";
import {
  ensureRootCauseAnalysis,
  pollAutofixState,
  resolveOrgAndIssueId,
  SEER_INSTRUCTION_FLAG,
} from "./utils.js";

type PlanFlags = {
  readonly json: boolean;
  readonly force: boolean;
  readonly fresh: boolean;
  readonly instruction?: string;
  readonly fields?: string[];
};

/** Context about why no solution was produced */
type NoSolutionContext = {
  /** Seer's reason for not producing a solution (from the artifact) */
  reason?: string;
  /** Root cause description that was analyzed */
  root_cause?: string;
  /** Files Seer examined during analysis */
  files_examined?: string[];
};

/** Return type for issue plan — includes state metadata and solution data */
type PlanData = {
  run_id: string | number;
  status: string;
  /** The solution data (without the artifact wrapper). Null when no solution is available. */
  solution: SolutionArtifact["data"] | null;
  /** Context about why no solution was produced. Only present when solution is null. */
  no_solution_context?: NoSolutionContext;
  code_changes?: CodeChange[];
  pull_requests?: PullRequestLink[];
  stop?: SingleRunStop;
};

function formatSingleRunFix(data: PlanData, changes: CodeChange[]): string {
  const lines: string[] = [];
  if (data.no_solution_context?.root_cause) {
    lines.push(
      `**Root cause:** ${text(data.no_solution_context.root_cause)}`,
      "",
    );
  }

  if (changes.length > 0) {
    lines.push("## Code changes", "");
    for (const repo of new Set(changes.map((change) => change.repo))) {
      lines.push(`**${text(repo)}**`, "");
      for (const change of changes.filter((c) => c.repo === repo)) {
        lines.push(
          `- ${text(change.path)} (+${change.added} −${change.removed})`,
        );
      }
      lines.push("");
    }
  } else if (data.stop) {
    lines.push(`**Seer stopped:** ${text(data.stop.reason)}`, "");
    lines.push(text(data.stop.suggestion), "");
  } else {
    lines.push(
      "Seer stopped after the root cause without changing code, for example because of the project's settings. Open the issue in Sentry for details.",
    );
  }

  if (data.pull_requests?.length) {
    lines.push("## Pull requests", "");
    for (const pr of data.pull_requests) {
      lines.push(`- ${text(pr.url)}`);
    }
  }

  return renderMarkdown(lines.join("\n"));
}

/**
 * Format solution plan data for human-readable terminal output.
 *
 * Returns the formatted solution, or a contextual message explaining
 * why no solution was produced.
 */
function formatPlanOutput(data: PlanData): string {
  if (data.code_changes) {
    return formatSingleRunFix(data, data.code_changes);
  }
  if (data.solution) {
    return formatSolution({ key: "solution", data: data.solution });
  }

  const lines: string[] = [];
  const ctx = data.no_solution_context;

  if (ctx?.reason) {
    lines.push(`No solution found: ${ctx.reason}`);
  } else {
    lines.push(
      "No solution found. Seer completed analysis but could not identify a code fix.",
    );
    if (ctx?.root_cause) {
      lines.push("");
      lines.push(`Root cause analyzed: ${ctx.root_cause}`);
    }
  }

  if (ctx?.files_examined && ctx.files_examined.length > 0) {
    lines.push("");
    lines.push("Files examined:");
    for (const file of ctx.files_examined) {
      lines.push(`  ${file}`);
    }
  }

  return lines.join("\n");
}

/**
 * Gather context about why Seer produced no solution.
 *
 * Returns undefined when there's nothing useful to report.
 */
function buildNoSolutionContext(
  state: AutofixState,
): NoSolutionContext | undefined {
  const reason = extractNoSolutionReason(state);
  const cause = extractRootCauses(state)[0];
  const files = cause ? extractExaminedFiles([cause]) : [];

  if (!(reason || cause?.description) && files.length === 0) {
    return;
  }

  const ctx: NoSolutionContext = {};
  if (reason) {
    ctx.reason = reason;
  }
  if (cause?.description) {
    ctx.root_cause = cause.description;
  }
  if (files.length > 0) {
    ctx.files_examined = files;
  }
  return ctx;
}

/**
 * Build the plan data object from autofix state.
 *
 * Stores `solution.data` (not the full artifact) to keep the JSON shape flat —
 * consumers get `{ run_id, status, solution: { one_line_summary, steps, ... } }`.
 *
 * When no solution is available, includes context about why (reason from the
 * API, root cause description, and files examined) so the user isn't left
 * with a bare "no solution found" message.
 */
function buildPlanData(state: AutofixState): PlanData {
  const solution = extractSolution(state);
  const data: PlanData = {
    run_id: requireAutofixRunId(state),
    status: state.status,
    solution: solution?.data ?? null,
  };

  if (!solution) {
    const noSolutionContext = buildNoSolutionContext(state);
    if (noSolutionContext) {
      data.no_solution_context = noSolutionContext;
    }
  }

  return data;
}

async function waitForSingleRun(
  state: AutofixState,
  org: string,
  issueId: string,
  json: boolean,
  issueInHint: string,
): Promise<PlanData> {
  const finalState = isTerminalStatus(state.status)
    ? state
    : await pollAutofixState({
        orgSlug: org,
        issueId,
        json,
        timeoutMessage:
          "Seer is still working on the fix after 6 minutes. Try again or check the issue in Sentry web UI.",
        timeoutHint:
          "The fix may still be in progress.\n" +
          `  Or retry: ${sentry`issue plan ${issueInHint}`}`,
      });

  if (finalState.status === "ERROR") {
    if (finalState.failure_reason === "out_of_credits") {
      throw new SeerError("out_of_credits", org);
    }
    throw new Error("Autofix failed. Check the Sentry web UI for details.");
  }
  if (finalState.status === "CANCELLED") {
    throw new Error("Autofix was cancelled.");
  }

  const data: PlanData = {
    ...buildPlanData(finalState),
    code_changes: extractCodeChanges(finalState),
  };
  const pullRequests = extractPullRequests(finalState);
  if (pullRequests.length > 0) {
    data.pull_requests = pullRequests;
  }
  const stop = extractSingleRunStop(finalState);
  if (stop) {
    data.stop = stop;
  }
  return data;
}

/**
 * Root cause analysis paused waiting for the user to confirm the identified root
 * cause before solution planning. When the session is interactive (a TTY and not
 * JSON output), show the root cause and ask whether to continue; the caller then
 * advances the run via {@link triggerSolutionPlanning}, which is how the Sentry
 * UI proceeds from this state.
 *
 * The Sentry API has no endpoint to submit a specific `cause_id` from the CLI
 * (selecting among candidates happens through the web UI's interactive run
 * state), so this is a confirm-to-continue rather than a picker. Throws a
 * {@link CliError} pointing at the Sentry UI when we cannot prompt (JSON mode,
 * non-TTY, no root cause) or the user declines.
 */
async function confirmRootCauseAndContinue(
  state: AutofixState,
  json: boolean,
): Promise<void> {
  const causes = json ? [] : extractRootCauses(state);
  const primaryCause = causes[0];

  if (isatty(0) && isatty(2) && primaryCause) {
    const log = logger.withTag("issue.plan");
    log.info("Root cause identified:");
    log.info(`"${primaryCause.description}"`);

    const proceed = await prompt("Generate a solution plan for it?", {
      type: "confirm",
      initial: true,
    });

    // The prompt returns a non-boolean (clack's cancel symbol) when cancelled.
    if (proceed === true) {
      return;
    }
  }

  throw new CliError(
    "Root cause analysis requires your input before a plan can be generated.\n" +
      "Open the issue in Sentry to select a root cause, then re-run this command.",
  );
}

/**
 * Warn that `--instruction` had no effect because the command kept existing
 * Seer output instead of starting a step.
 *
 * @param instruction - The `--instruction` value, if any
 * @param why - What was kept and how to apply the instruction
 */
function warnInstructionUnused(
  instruction: string | undefined,
  why: string,
): void {
  if (instruction) {
    logger
      .withTag("issue.plan")
      .warn(`--instruction was not sent to Seer. ${why}`);
  }
}

export const planCommand = buildCommand({
  docs: {
    brief: "Generate a solution plan using Seer AI",
    fullDescription:
      "Generate a solution plan for a Sentry issue using Seer AI.\n\n" +
      "This command automatically runs root cause analysis if needed, then " +
      "generates a solution plan with specific implementation steps to fix the issue.\n\n" +
      "Use --force to regenerate a plan even if one already exists.\n" +
      "--instruction gives Seer extra guidance for the plan it creates; an\n" +
      "existing plan is kept as it is unless you also pass --force.\n\n" +
      ISSUE_FORMATS_HELP +
      "\n\n" +
      "Full short IDs use SENTRY_ORG, .sentryclirc, or 'sentry cli defaults' for the org.\n" +
      "Without a configured org, the CLI uses a matching DSN or searches accessible orgs.\n\n" +
      "Prerequisites:\n" +
      "  - GitHub integration configured for your organization\n" +
      "  - Code mappings set up for your project",
    examples: [
      {
        description: "Generate a fix plan (runs explain first if needed)",
        run: "issue plan 123456789",
      },
      {
        description: "Generate a fix plan for the most recent issue",
        run: "issue plan @latest",
      },
      {
        description: "Use a short ID with an organization prefix",
        run: "issue plan my-org/MYPROJECT-ABC",
      },
      {
        description: "Force a fresh plan even if one already exists",
        run: "issue plan 123456789 --force",
      },
      {
        description: "Create a new plan with extra guidance for Seer",
        run: 'issue plan 123456789 --force --instruction "Keep the public API unchanged"',
      },
    ],
  },
  output: {
    human: formatPlanOutput,
  },
  parameters: {
    positional: issuePositional({ command: "plan" }),
    flags: {
      force: {
        kind: "boolean",
        brief: "Force new plan even if one exists",
        default: false,
      },
      instruction: SEER_INSTRUCTION_FLAG,
      fresh: FRESH_FLAG,
    },
    aliases: FRESH_ALIASES,
  },
  async *func(this: SentryContext, flags: PlanFlags, target: IssueTarget) {
    applyFreshFlag(flags);
    const { cwd } = this;
    const issueArg = requireIssueArgument(target.parsed, { command: "plan" });
    const issueInHint = issueArgumentInHint(issueArg);

    let resolvedOrg: string | undefined;

    try {
      const { org, issueId: numericId } = await resolveOrgAndIssueId({
        issueArg,
        cwd,
        command: "plan",
      });
      resolvedOrg = org;

      // Ensure root cause analysis exists (runs explain if needed)
      const state = await ensureRootCauseAnalysis({
        org,
        issueId: numericId,
        json: flags.json,
      });

      if (isSingleRun(state)) {
        warnInstructionUnused(
          flags.instruction,
          `Seer runs this issue in a single run that the plan step cannot change. Use '${sentry`issue explain ${issueInHint} --force --instruction <text>`}' to start a new run with it.`,
        );
        return yield new CommandOutput(
          await waitForSingleRun(
            state,
            org,
            numericId,
            flags.json,
            issueInHint,
          ),
        );
      }

      // Root cause analysis can pause waiting for the user to confirm the
      // root cause before planning. When running interactively, confirm in the
      // terminal and continue; otherwise point them at the Sentry UI.
      if (state.status === "WAITING_FOR_USER_RESPONSE") {
        await confirmRootCauseAndContinue(state, flags.json);
      }

      // Check if solution already exists (skip if --force)
      if (!flags.force) {
        const existingSolution = extractSolution(state);
        if (existingSolution) {
          warnInstructionUnused(
            flags.instruction,
            "Kept the existing plan. Pass --force to create a new plan with it.",
          );
          return yield new CommandOutput(buildPlanData(state));
        }
      }

      // Trigger solution planning
      const causes = extractRootCauses(state);
      if (!flags.json && causes.length > 0) {
        const log = logger.withTag("issue.plan");
        const cause = causes[0];
        if (cause) {
          log.info("Creating plan...");
          log.info(`"${cause.description}"`);
        }
      }

      await triggerSolutionPlanning(
        org,
        numericId,
        requireAutofixRunId(state),
        flags.instruction,
      );

      // Poll until solution is ready or terminal
      const finalState = await pollAutofixState({
        orgSlug: org,
        issueId: numericId,
        json: flags.json,
        stopOnWaitingForUser: true,
        timeoutMessage:
          "Plan creation timed out after 6 minutes. Try again or check the issue in Sentry web UI.",
        timeoutHint:
          "The plan may still be generated in the background.\n" +
          `  Or retry: ${sentry`issue plan ${issueInHint}`}`,
      });

      if (finalState.status === "ERROR") {
        if (finalState.failure_reason === "out_of_credits") {
          throw new SeerError("out_of_credits", org);
        }
        throw new Error(
          "Plan creation failed. Check the Sentry web UI for details.",
        );
      }

      if (finalState.status === "CANCELLED") {
        throw new Error("Plan creation was cancelled.");
      }

      if (finalState.status === "WAITING_FOR_USER_RESPONSE") {
        throw new CliError(
          "Plan creation requires your input in the Sentry UI.\n" +
            "Open the issue in Sentry to provide the requested information, then re-run this command.",
        );
      }

      return yield new CommandOutput(buildPlanData(finalState));
    } catch (error) {
      if (error instanceof ApiError) {
        throw handleSeerApiError(
          error.status,
          error.detail,
          resolvedOrg,
          error.code,
          error.denialReason,
        );
      }
      throw error;
    }
  },
});
