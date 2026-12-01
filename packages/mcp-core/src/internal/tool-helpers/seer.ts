import type {
  AutofixConflictResponse,
  AutofixPaymentRequiredResponse,
} from "@sentry/api";
import { z } from "zod";
import type { AutofixRunState } from "../../api-client/index";
import type { Issue } from "../../api-client/types";
import { isPlainObject } from "../type-guards";

type AutofixRun = NonNullable<AutofixRunState["autofix"]>;

export const SEER_POLLING_INTERVAL = 5000; // 5 seconds
export const SEER_TIMEOUT = 5 * 60 * 1000; // 5 minutes
export const SEER_MAX_RETRIES = 3; // Maximum retries for transient failures
export const SEER_INITIAL_RETRY_DELAY = 1000; // 1 second initial retry delay

/**
 * Seer Autofix only supports error-style issues today. Metric alert issues
 * (issueCategory "metric" / issueType "metric_issue") are not supported.
 */
export function isSeerSupportedIssue(
  issue: Pick<Issue, "issueCategory" | "issueType">,
): boolean {
  if (issue.issueCategory === "metric") {
    return false;
  }
  if (issue.issueType === "metric_issue") {
    return false;
  }
  return true;
}

/**
 * Format user-facing guidance when Seer cannot analyze the issue type.
 */
export function getSeerUnsupportedIssueMessage(
  issue: Pick<Issue, "shortId" | "issueCategory" | "issueType">,
): string {
  const category = issue.issueCategory ?? "metric";
  const typeLabel = issue.issueType ?? category;

  return [
    `# Seer Analysis Not Available for Issue ${issue.shortId}`,
    "",
    `Seer Autofix does not support **${typeLabel}** issues (${category} category).`,
    "",
    "**Suggested alternatives:**",
    "- Use `get_issue_details` or `get_sentry_resource` to inspect the metric alert rule and threshold details",
    "- Use `search_issues` to find related error issues that may explain the metric spike",
    "- Use `search_metrics` (or `search_traces` for span-based alerts) to query the underlying data",
  ].join("\n");
}

export function getStatusDisplayName(status: string): string {
  switch (status) {
    case "completed":
      return "Complete";
    case "error":
      return "Failed";
    case "awaiting_user_input":
      return "Waiting for Response";
    case "processing":
      return "Processing";
    default:
      return status;
  }
}

/**
 * Check if an autofix status is terminal (no more updates expected)
 */
export function isTerminalStatus(status: string): boolean {
  return ["completed", "error", "awaiting_user_input"].includes(status);
}

/**
 * Check if an autofix status requires human intervention
 */
export function isHumanInterventionStatus(status: string): boolean {
  return status === "awaiting_user_input";
}

/**
 * Get guidance message for human intervention states
 */
export function getHumanInterventionGuidance(status: string): string {
  if (status === "awaiting_user_input") {
    return "\nSeer is waiting for your response to proceed. Please review the analysis and provide feedback.\n";
  }
  return "";
}

export const SEER_START_OUT_OF_CREDITS_MESSAGE =
  "Your organization does not have enough credits to start an Autofix run. Someone with billing access can adjust Seer spend and auto-reload in Sentry.";

export const SEER_CONTINUE_OUT_OF_CREDITS_MESSAGE =
  "Your organization does not have enough credits to continue your Autofix run. Someone with billing access can adjust Seer spend and auto-reload in Sentry.";

export const SEER_DAILY_CAP_MESSAGE =
  "Your organization has reached its daily Seer spend limit. Someone with billing access can raise the limit in Sentry, or you can try again tomorrow.";

export const SEER_NO_QUOTA_MESSAGE =
  "Your organization does not have enough Seer quota to start an Autofix run.";

/**
 * Whether each 402 `code` in the API schema means out of credits. Keyed by the
 * generated type, so a code added to the schema fails type-checking until it
 * is mapped here.
 */
const SEER_OUT_OF_CREDITS_CODES: Record<
  AutofixPaymentRequiredResponse["code"],
  boolean
> = {
  seer_out_of_credits: true,
  seer_out_of_quota: false,
};

/** The credit denial reasons in the API schema that the auto-reload link can carry. */
const SEER_OUT_OF_CREDITS_DENIAL_REASONS: Record<
  NonNullable<AutofixPaymentRequiredResponse["denialReason"]>,
  true
> = {
  daily_cap_exceeded: true,
  not_enough_credits: true,
};

/** The out-of-credits message for each 402 `denialReason` in the API schema, for runs not yet started. */
const SEER_START_DENIAL_MESSAGES: Record<
  NonNullable<AutofixPaymentRequiredResponse["denialReason"]>,
  string
> = {
  daily_cap_exceeded: SEER_DAILY_CAP_MESSAGE,
  not_enough_credits: SEER_START_OUT_OF_CREDITS_MESSAGE,
};

/** The out-of-credits message for each run state `credit_denial_reason`, for runs stopped partway. */
const SEER_CONTINUE_DENIAL_MESSAGES: Record<
  NonNullable<AutofixPaymentRequiredResponse["denialReason"]>,
  string
> = {
  daily_cap_exceeded: SEER_DAILY_CAP_MESSAGE,
  not_enough_credits: SEER_CONTINUE_OUT_OF_CREDITS_MESSAGE,
};

/**
 * Whether each 409 `code` in the API schema means Seer setup is missing.
 * Exhaustive for the same reason.
 */
const SEER_SETUP_REQUIRED_CODES: Record<
  NonNullable<AutofixConflictResponse["code"]>,
  boolean
> = {
  scm_integration_required: true,
  repos_not_linked: true,
  run_in_flight: false,
};

/**
 * `values[key]` when `key` is one of the record's own keys, so an untrusted
 * value such as `constructor` from an error body matches nothing.
 */
function lookupKnownKey<K extends string, V>(
  values: Record<K, V>,
  key: unknown,
): V | undefined {
  return typeof key === "string" && Object.hasOwn(values, key)
    ? values[key as K]
    : undefined;
}

/**
 * Explain a 402 from starting a run. Sentry tags the 402 with a `code`. Older
 * Sentry versions send the out-of-quota 402 as a bare string with no code, so
 * anything that isn't out of credits is treated as out of quota.
 */
export function getSeerPaymentRequiredMessage(
  responseBody: unknown,
  autoReloadUrl: string,
): string {
  if (
    !isPlainObject(responseBody) ||
    !lookupKnownKey(SEER_OUT_OF_CREDITS_CODES, responseBody["code"])
  ) {
    return SEER_NO_QUOTA_MESSAGE;
  }
  const denialReason = responseBody["denialReason"];
  const message =
    lookupKnownKey(SEER_START_DENIAL_MESSAGES, denialReason) ??
    SEER_START_OUT_OF_CREDITS_MESSAGE;
  return `${message}${formatAutoReloadLink(autoReloadUrl, denialReason)}`;
}

/**
 * The auto-reload link, with the denial reason after a colon when it's one
 * Sentry's billing page knows.
 */
function formatAutoReloadLink(
  autoReloadUrl: string,
  denialReason: unknown,
): string {
  const url = lookupKnownKey(SEER_OUT_OF_CREDITS_DENIAL_REASONS, denialReason)
    ? `${autoReloadUrl}:${denialReason as string}`
    : autoReloadUrl;
  return `\n\n**Configure auto-reload**: ${url}`;
}

/**
 * Explain a 409 from starting a run when Seer is not set up for the issue's
 * project. Returns null for any other 409, such as a run already in flight.
 */
export function getSeerSetupRequiredMessage(
  responseBody: unknown,
): string | null {
  if (
    !isPlainObject(responseBody) ||
    !lookupKnownKey(SEER_SETUP_REQUIRED_CODES, responseBody["code"]) ||
    typeof responseBody["detail"] !== "string"
  ) {
    return null;
  }
  return [
    responseBody["detail"],
    "",
    "Retrying won't help until someone sets this up in Sentry. Investigate without Seer by reading the issue and its events.",
  ].join("\n");
}

/**
 * Explain why a failed run stopped, when Seer gives a reason we can explain.
 */
export function getFailureReasonGuidance(
  failureReason: string | null | undefined,
  creditDenialReason: string | null | undefined,
  autoReloadUrl: string,
): string {
  if (failureReason === "out_of_credits") {
    const message =
      lookupKnownKey(SEER_CONTINUE_DENIAL_MESSAGES, creditDenialReason) ??
      SEER_CONTINUE_OUT_OF_CREDITS_MESSAGE;
    return `\n${message}${formatAutoReloadLink(autoReloadUrl, creditDenialReason)}\n`;
  }
  return "";
}

function escapeXmlAttribute(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function wrapSeerAnalysisOutput({
  output,
  runId,
  step,
  includeProvenanceTags,
}: {
  output: string;
  runId?: number;
  step: string;
  includeProvenanceTags: boolean;
}): string {
  if (!includeProvenanceTags) {
    return `${output.trimEnd()}\n`;
  }

  const attrs = [
    runId === undefined ? null : `run_id="${escapeXmlAttribute(runId)}"`,
    `step="${escapeXmlAttribute(step)}"`,
  ].filter(Boolean);

  return `<seer_analysis ${attrs.join(" ")}>\n${output.trimEnd()}\n</seer_analysis>\n`;
}

// Artifact data shapes from getsentry/sentry's
// `src/sentry/seer/autofix/artifact_schemas.py`. Fields are LLM-generated, so
// everything is treated as optional.
const RootCauseArtifactDataSchema = z.object({
  one_line_description: z.string().optional(),
  headline: z.string().optional(),
  cause: z.string().optional(),
  five_whys: z.array(z.string()).default([]),
  reproduction_steps: z.array(z.string()).default([]),
});

const SolutionArtifactDataSchema = z.object({
  one_line_summary: z.string().optional(),
  steps: z
    .array(
      z.object({
        title: z.string().default(""),
        description: z.string().default(""),
      }),
    )
    .default([]),
});

/**
 * Collect the latest artifact data for each key across the run's blocks,
 * mirroring `SeerRunState.get_artifacts()` in getsentry/sentry.
 */
function getAutofixArtifacts(autofix: AutofixRun): Record<string, unknown> {
  const artifacts: Record<string, unknown> = {};
  for (const block of autofix.blocks) {
    for (const artifact of block.artifacts) {
      if (artifact.data) {
        artifacts[artifact.key] = artifact.data;
      }
    }
  }
  return artifacts;
}

function formatRootCauseArtifact(data: unknown): string | null {
  const parsed = RootCauseArtifactDataSchema.safeParse(data);
  if (!parsed.success) {
    return null;
  }
  const {
    one_line_description,
    headline,
    cause,
    five_whys,
    reproduction_steps,
  } = parsed.data;

  const sections: string[] = [];
  const summary = one_line_description || headline;
  if (summary) {
    sections.push(summary);
  }
  if (cause) {
    sections.push(cause);
  }
  if (five_whys.length > 0) {
    sections.push(five_whys.map((why, i) => `${i + 1}. ${why}`).join("\n"));
  }
  if (reproduction_steps.length > 0) {
    sections.push(reproduction_steps.map((step) => `- ${step}`).join("\n"));
  }
  return sections.length > 0 ? sections.join("\n\n") : null;
}

function formatSolutionArtifact(data: unknown): string | null {
  const parsed = SolutionArtifactDataSchema.safeParse(data);
  if (!parsed.success) {
    return null;
  }
  const { one_line_summary, steps } = parsed.data;

  const sections: string[] = [];
  if (one_line_summary) {
    sections.push(one_line_summary);
  }
  if (steps.length > 0) {
    sections.push(
      steps
        .map((step) => `- **${step.title}**: ${step.description}`)
        .join("\n"),
    );
  }
  return sections.length > 0 ? sections.join("\n\n") : null;
}

/**
 * Render the analysis content of an agent-based autofix run: the root cause
 * and solution artifacts, plus links to any pull requests the run created.
 */
export function getOutputForAutofixRun(
  autofix: AutofixRun,
  options: { includeProvenanceTags?: boolean } = {},
): string {
  const includeProvenanceTags = options.includeProvenanceTags ?? true;
  const artifacts = getAutofixArtifacts(autofix);
  let output = "";

  const rootCause = formatRootCauseArtifact(artifacts["root_cause"]);
  if (rootCause) {
    output += wrapSeerAnalysisOutput({
      output: `## Root Cause Analysis\n\n${rootCause}`,
      runId: autofix.run_id,
      step: "root_cause",
      includeProvenanceTags,
    });
    output += "\n";
  }

  const solution = formatSolutionArtifact(artifacts["solution"]);
  if (solution) {
    output += wrapSeerAnalysisOutput({
      output: `## Proposed Solution\n\n${solution}`,
      runId: autofix.run_id,
      step: "solution",
      includeProvenanceTags,
    });
    output += "\n";
  }

  const prLinks = Object.entries(autofix.repo_pr_states ?? {})
    .filter(([, prState]) => prState.pr_url)
    .map(([repoName, prState]) => `- ${repoName}: ${prState.pr_url}`);
  if (prLinks.length > 0) {
    output += `## Pull Requests\n\n${prLinks.join("\n")}\n`;
  }

  return output;
}

/**
 * One-line root cause and solution summaries from the run's artifacts, for
 * compact displays like the issue-details Seer section.
 */
export function getAutofixArtifactSummaries(autofix: AutofixRun): {
  rootCause: string | null;
  solution: string | null;
} {
  const artifacts = getAutofixArtifacts(autofix);
  const rootCause = RootCauseArtifactDataSchema.safeParse(
    artifacts["root_cause"],
  );
  const solution = SolutionArtifactDataSchema.safeParse(artifacts["solution"]);
  return {
    rootCause:
      (rootCause.success &&
        (rootCause.data.one_line_description || rootCause.data.headline)) ||
      null,
    solution: (solution.success && solution.data.one_line_summary) || null,
  };
}

/**
 * The agent's currently in-progress todo, used as a progress indicator while
 * a run is processing.
 */
export function getActiveAutofixTodo(autofix: AutofixRun): string | null {
  for (let i = autofix.blocks.length - 1; i >= 0; i--) {
    const todos = autofix.blocks[i]?.todos;
    if (!todos?.length) {
      continue;
    }
    const active = todos.find((todo) => todo.status === "in_progress");
    return active ? active.content : null;
  }
  return null;
}
