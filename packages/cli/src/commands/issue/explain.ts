/**
 * sentry issue explain
 *
 * Get root cause analysis for a Sentry issue using Seer AI.
 */

import type { SentryContext } from "../../context.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import { ApiError, stringifyUnknown } from "../../lib/errors.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import {
  formatIssueExplain,
  handleSeerApiError,
  type IssueExplainResult,
  jsonTransformIssueExplain,
} from "../../lib/formatters/seer.js";
import {
  applyFreshFlag,
  FRESH_ALIASES,
  FRESH_FLAG,
} from "../../lib/list-command.js";
import {
  type IssueArgument,
  issueArgumentInHint,
} from "../../lib/issue-arguments.js";
import { logger } from "../../lib/logger.js";
import { extractRootCauses, isSingleRun } from "../../types/seer.js";
import {
  ISSUE_FORMATS_HELP,
  type IssuesArguments,
  issuesPositional,
} from "./positional.js";
import {
  ensureRootCauseAnalysis,
  mapIssueArgsConcurrently,
  resolveOrgAndIssueId,
  SEER_INSTRUCTION_FLAG,
} from "./utils.js";

const log = logger.withTag("issue.explain");
const usageHint = () => sentry`issue explain <issue> [<issue>...]`;

type ExplainFlags = {
  readonly json: boolean;
  readonly force: boolean;
  readonly fresh: boolean;
  readonly instruction?: string;
  readonly fields?: string[];
};

async function analyzeIssue(
  issueArg: IssueArgument,
  cwd: string,
  flags: ExplainFlags,
  suppressProgress: boolean,
): Promise<IssueExplainResult> {
  let resolvedOrg: string | undefined;

  try {
    const { org, issueId } = await resolveOrgAndIssueId({
      issueArg,
      cwd,
      command: "explain",
    });
    resolvedOrg = org;

    const state = await ensureRootCauseAnalysis({
      org,
      issueId,
      json: suppressProgress,
      force: flags.force,
      instruction: flags.instruction,
    });
    const rootCauses = extractRootCauses(state);
    if (rootCauses.length === 0) {
      throw new Error(
        "Analysis completed but no root causes found. " +
          "The issue may not have enough context for root cause analysis.",
      );
    }

    return {
      issue: issueArg.text,
      org,
      issueId,
      rootCauses,
      singleRun: isSingleRun(state),
    };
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
}

export const explainCommand = buildCommand({
  docs: {
    brief: "Analyze one or more issues using Seer AI",
    fullDescription:
      "Get root cause analyses for one or more Sentry issues using Seer AI.\n\n" +
      "This command analyzes the issue and provides:\n" +
      "  - Identified root causes\n" +
      "  - Reproduction steps\n" +
      "  - Relevant code locations\n\n" +
      "The analysis may take a few minutes for new issues.\n" +
      "Use --force to trigger a fresh analysis even if one already exists.\n" +
      "--instruction gives Seer extra guidance for a new analysis; an existing\n" +
      "analysis is kept as it is unless you also pass --force.\n\n" +
      ISSUE_FORMATS_HELP +
      "\n\n" +
      "Full short IDs use SENTRY_ORG, .sentryclirc, or 'sentry cli defaults' for the org.\n" +
      "Without a configured org, the CLI uses a matching DSN or searches accessible orgs.\n\n" +
      "Multiple issue IDs can be passed as separate arguments or newline-separated\n" +
      "within a single argument.",
    examples: [
      {
        description:
          "Analyze the root cause of an issue (may take a few minutes for new issues)",
        run: "issue explain 123456789",
      },
      {
        description: "Explain the most recent issue",
        run: "issue explain @latest",
      },
      {
        description: "Explain the most frequently occurring issue",
        run: "issue explain @most_frequent",
      },
      {
        description: "Use a short ID with an organization prefix",
        run: "issue explain my-org/MYPROJECT-ABC",
      },
      {
        description: "Analyze multiple issues in one invocation",
        run: "issue explain FRONT-ABC BACK-2",
      },
      {
        description: "Force a fresh analysis",
        run: "issue explain 123456789 --force",
      },
      {
        description: "Start a fresh analysis with extra guidance for Seer",
        run: 'issue explain 123456789 --force --instruction "Focus on the payment retry path"',
      },
      {
        description: "Output root causes as JSON",
        run: "issue explain 123456789 --json",
      },
    ],
  },
  output: {
    human: formatIssueExplain,
    jsonTransform: jsonTransformIssueExplain,
  },
  parameters: {
    positional: issuesPositional({
      brief: "One or more issue IDs, or quoted search text",
      usageHint: usageHint,
      distinct: true,
    }),
    flags: {
      force: {
        kind: "boolean",
        brief: "Force new analysis even if one exists",
        default: false,
      },
      instruction: SEER_INSTRUCTION_FLAG,
      fresh: FRESH_FLAG,
    },
    aliases: FRESH_ALIASES,
  },
  async *func(
    this: SentryContext,
    flags: ExplainFlags,
    issues: IssuesArguments,
  ) {
    applyFreshFlag(flags);
    const { cwd } = this;

    // Never empty: the positional requires an issue
    const issueArgs = await issues.resolved;
    const [primary] = issueArgs;
    const primaryArg = primary && issueArgumentInHint(primary);

    const isBatch = issueArgs.length > 1;
    if (isBatch && !flags.json) {
      log.info(`Analyzing ${issueArgs.length} issues...`);
    }
    const results = await mapIssueArgsConcurrently(
      issueArgs,
      (issueArg) => analyzeIssue(issueArg, cwd, flags, flags.json || isBatch),
      (issueArg, reason) => {
        log.warn(
          `Failed to analyze issue ${issueArg.text}: ${stringifyUnknown(reason)}`,
        );
      },
    );

    yield new CommandOutput({
      results,
      requestedCount: issueArgs.length,
    });
    return isBatch
      ? undefined
      : {
          hint: `${results[0]?.singleRun ? "To see the fix" : "To create a plan"}, run: ${sentry`issue plan ${primaryArg}`}`,
        };
  },
});
