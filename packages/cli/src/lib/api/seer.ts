/**
 * Seer AI API functions
 *
 * Functions for Seer-powered root cause analysis, autofix state,
 * and solution planning. The autofix endpoint returns agent blocks
 * instead of steps.
 */

import {
  getOrganizationIssueAutofixState,
  type StartOrganizationIssueAutofixResponse,
  startOrganizationIssueAutofix,
} from "@sentry/api";
import { AutofixResponseSchema, type AutofixState } from "../../types/seer.js";

import {
  getOrgSdkConfig,
  unwrapResult,
  unwrapValidatedResult,
} from "./infrastructure.js";

/**
 * Normalize agent status values to the uppercase format used throughout the CLI.
 *
 * The agent endpoint returns lowercase statuses (`processing`, `completed`,
 * `error`, `awaiting_user_input`, `canceled`) while the CLI expects uppercase
 * (`PROCESSING`, `COMPLETED`, `ERROR`, `WAITING_FOR_USER_RESPONSE`, `CANCELLED`).
 *
 * Explicit cases are required for any status whose CLI name differs from a naive
 * `toUpperCase()`. In particular `canceled` (US spelling) must map to `CANCELLED`
 * (British, used in TERMINAL_STATUSES) — otherwise `isTerminalStatus("CANCELED")`
 * returns false and polling spins until timeout. `awaiting_user_input` maps to
 * `WAITING_FOR_USER_RESPONSE`.
 */
export function normalizeAgentStatus(
  status: string | null | undefined,
): string {
  if (!status) {
    return "PROCESSING";
  }
  switch (status) {
    case "processing":
      return "PROCESSING";
    case "completed":
      return "COMPLETED";
    case "error":
      return "ERROR";
    case "canceled":
    case "cancelled":
      return "CANCELLED";
    case "awaiting_user_input":
      return "WAITING_FOR_USER_RESPONSE";
    case "need_more_information":
      return "NEED_MORE_INFORMATION";
    default:
      return status.toUpperCase();
  }
}

/** The `user_context` body field for an instruction, or nothing without one. */
function userContext(instruction: string | undefined): {
  user_context?: string;
} {
  return instruction ? { user_context: instruction } : {};
}

/**
 * Trigger root cause analysis for an issue using Seer AI.
 * Uses the agent-based endpoint with region-aware routing.
 *
 * @param orgSlug - The organization slug
 * @param issueId - The numeric Sentry issue ID
 * @param instruction - Extra guidance Seer appends to the step's prompt
 * @returns The trigger response with `sentry_run_id` and the legacy `run_id`
 * @throws {ApiError} On API errors (402 = no budget, 403 = not enabled)
 */
export async function triggerRootCauseAnalysis(
  orgSlug: string,
  issueId: string,
  instruction?: string,
): Promise<{ run_id?: number; sentry_run_id: string | null }> {
  const result = await startOrganizationIssueAutofix({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug, issue_id: issueId },
    body: {
      step: "root_cause",
      referrer: "api.cli",
      ...userContext(instruction),
    },
  });
  return unwrapResult<StartOrganizationIssueAutofixResponse>(
    result,
    "Failed to start root cause analysis",
  );
}

/**
 * Get the current autofix state for an issue.
 * Uses the agent-based endpoint with region-aware routing.
 *
 * @param orgSlug - The organization slug
 * @param issueId - The numeric Sentry issue ID
 * @param signal - Aborts the request, including its retries
 * @returns The autofix state, or null if no autofix has been run
 */
export async function getAutofixState(
  orgSlug: string,
  issueId: string,
  signal?: AbortSignal,
): Promise<AutofixState | null> {
  const result = await getOrganizationIssueAutofixState({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug, issue_id: issueId },
    ...(signal && { signal }),
  });
  const data = unwrapValidatedResult(
    result,
    "Failed to get autofix state",
    AutofixResponseSchema,
    `/organizations/${orgSlug}/issues/${issueId}/autofix/`,
  );

  if (!data.autofix) {
    return null;
  }

  // Normalize agent status to uppercase format used by the CLI
  data.autofix.status = normalizeAgentStatus(data.autofix.status);
  return data.autofix;
}

/**
 * Trigger solution planning for an existing autofix run.
 *
 * Posts to the agent-based autofix endpoint with `step: "solution"` and
 * the existing run ID (from {@link requireAutofixRunId}).
 *
 * @param orgSlug - The organization slug
 * @param issueId - The numeric Sentry issue ID
 * @param runId - The autofix run ID (see {@link requireAutofixRunId})
 * @param instruction - Extra guidance Seer appends to the step's prompt
 * @returns The response from the API
 */
export async function triggerSolutionPlanning(
  orgSlug: string,
  issueId: string,
  runId: string | number,
  instruction?: string,
): Promise<unknown> {
  // A UUID sent under run_id (an IntegerField) fails server-side validation.
  const runIdBodyField =
    typeof runId === "string" ? { sentry_run_id: runId } : { run_id: runId };

  const result = await startOrganizationIssueAutofix({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug, issue_id: issueId },
    body: {
      step: "solution",
      ...runIdBodyField,
      referrer: "api.cli",
      ...userContext(instruction),
    },
  });
  return unwrapResult<StartOrganizationIssueAutofixResponse>(
    result,
    "Failed to start solution planning",
  );
}
