import { z } from "zod";
import { ApiError, ApiServerError } from "../../api-client/index";
import { retryWithBackoff, sleep } from "../../internal/fetch-utils";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import {
  assertIssueWithinProjectConstraint,
  parseIssueParams,
} from "../../internal/tool-helpers/issue";
import {
  getActiveAutofixTodo,
  getFailureReasonGuidance,
  getHumanInterventionGuidance,
  getOutputForAutofixRun,
  getSeerPaymentRequiredMessage,
  getSeerSetupRequiredMessage,
  getSeerUnsupportedIssueMessage,
  getStatusDisplayName,
  isSeerSupportedIssue,
  isTerminalStatus,
  SEER_INITIAL_RETRY_DELAY,
  SEER_MAX_RETRIES,
  SEER_POLLING_INTERVAL,
  SEER_TIMEOUT,
} from "../../internal/tool-helpers/seer";
import {
  ParamIssueShortId,
  ParamIssueUrl,
  ParamOrganizationSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

export default defineTool({
  name: "analyze_issue_with_seer",
  title: "Analyze Issue with Seer",
  skills: ["seer"], // Only available in seer skill
  requiredScopes: [], // No Sentry API scopes required - authorization via 'seer' skill
  description:
    "Run Seer AI root cause analysis on a Sentry issue and return the root cause, affected code locations, and a suggested code fix. Returns an existing analysis at once; a new one takes minutes and spends Seer credits, so call it only when the user asks for Seer or a fix, or the issue details do not show the cause. Does not support metric alert issues.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug.optional(),
    regionUrl: ParamRegionUrl.nullable().default(null),
    issueId: ParamIssueShortId.optional(),
    issueUrl: ParamIssueUrl.optional(),
    instruction: z
      .string()
      .describe("Extra guidance for the analysis.")
      .optional(),
    force: z
      .boolean()
      .describe(
        "Start a new Seer analysis even when a completed run already exists (spends Seer credits). Omit to reuse an existing analysis.",
      )
      .optional(),
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const { organizationSlug: orgSlug, issueId: parsedIssueId } =
      parseIssueParams({
        organizationSlug: params.organizationSlug,
        issueId: params.issueId,
        issueUrl: params.issueUrl,
      });

    setTargetTagsAndAttributes({ organizationSlug: orgSlug });

    const issue = await apiService.getIssue({
      organizationSlug: orgSlug,
      issueId: parsedIssueId,
    });

    assertIssueWithinProjectConstraint({
      issue,
      projectSlug: context.constraints.projectSlug,
    });

    if (!isSeerSupportedIssue(issue)) {
      return getSeerUnsupportedIssueMessage(issue);
    }

    let output = `# Seer Analysis for Issue ${parsedIssueId}\n\n`;

    // Step 1: Check if analysis already exists
    let autofixState = await retryWithBackoff(
      () =>
        apiService.getAutofixState({
          organizationSlug: orgSlug,
          issueId: parsedIssueId,
        }),
      {
        maxRetries: SEER_MAX_RETRIES,
        initialDelay: SEER_INITIAL_RETRY_DELAY,
        signal: context.signal,
        shouldRetry: (error) => {
          // Retry on server errors (5xx) or non-API errors (network issues)
          return (
            error instanceof ApiServerError || !(error instanceof ApiError)
          );
        },
      },
    );

    // Step 2: Start analysis if none exists, the last one failed, or the caller
    // explicitly requested a fresh run (`force: true`) to replace a terminal run.
    // Never start a duplicate run while one is still in progress.
    const previousRun = autofixState.autofix;
    const forceReplace =
      params.force === true &&
      previousRun !== null &&
      previousRun.status !== "error" &&
      isTerminalStatus(previousRun.status);
    let expectedRunId: number | undefined;

    if (!previousRun || previousRun.status === "error" || forceReplace) {
      let startResult: Awaited<ReturnType<typeof apiService.startAutofix>>;
      try {
        startResult = await apiService.startAutofix({
          organizationSlug: orgSlug,
          issueId: parsedIssueId,
          instruction: params.instruction,
        });
      } catch (error) {
        // Sentry answers 402 before starting a run when the org is out of
        // Seer credits or quota.
        if (error instanceof ApiError && error.status === 402) {
          output += `## Analysis Not Started\n\n${getSeerPaymentRequiredMessage(error.responseBody, apiService.getSeerAutoReloadUrl(orgSlug))}\n`;
          // The previous run may already hold paid-for analysis (either partial
          // results from a failed run, or a prior completed run when `force` was set).
          const previousOutput = previousRun
            ? getOutputForAutofixRun(previousRun)
            : "";
          if (previousRun && previousOutput) {
            output +=
              previousRun.status === "error"
                ? `\nThe previous analysis (Run ID: ${previousRun.run_id}) failed before it finished. Its partial results:\n\n${previousOutput}`
                : `\nPrevious analysis (Run ID: ${previousRun.run_id}) results:\n\n${previousOutput}`;
          }
          return output;
        }
        // Sentry answers 409 with a setup code when the org has no SCM
        // integration or the project has no linked repositories.
        if (error instanceof ApiError && error.status === 409) {
          const setupMessage = getSeerSetupRequiredMessage(error.responseBody);
          if (setupMessage) {
            output += `## Analysis Not Started\n\n${setupMessage}\n`;
            return output;
          }
        }
        throw error;
      }
      expectedRunId = startResult.run_id;
      output += forceReplace
        ? `Starting a new analysis to replace existing Run ID ${previousRun.run_id}...\n\n`
        : previousRun
          ? `Previous analysis (Run ID: ${previousRun.run_id}) failed, starting a new one...\n\n`
          : `Starting new analysis...\n\n`;
      output += `Analysis started with Run ID: ${startResult.run_id}\n\n`;

      // Give it a moment to initialize
      await sleep(1000, context.signal);

      // Refresh state with retry logic
      autofixState = await retryWithBackoff(
        () =>
          apiService.getAutofixState({
            organizationSlug: orgSlug,
            issueId: parsedIssueId,
          }),
        {
          maxRetries: SEER_MAX_RETRIES,
          initialDelay: SEER_INITIAL_RETRY_DELAY,
          signal: context.signal,
          shouldRetry: (error) => {
            // Retry on server errors (5xx) or non-API errors (network issues)
            return (
              error instanceof ApiServerError || !(error instanceof ApiError)
            );
          },
        },
      );
    } else {
      output += `Found existing analysis (Run ID: ${previousRun.run_id})\n\n`;

      // Completed and waiting-for-input runs are returned as they are
      const existingStatus = previousRun.status;
      if (isTerminalStatus(existingStatus)) {
        if (params.instruction?.trim()) {
          output +=
            "Note: Returned the existing analysis without applying `instruction`. Pass `force: true` to start a new analysis with your instruction (spends Seer credits).\n\n";
        }
        output += `## Analysis ${getStatusDisplayName(existingStatus)}\n\n`;
        output += getOutputForAutofixRun(previousRun);

        if (existingStatus !== "completed") {
          output += `\n**Status**: ${existingStatus}\n`;
          output += getHumanInterventionGuidance(existingStatus);
          output += "\n";
        }

        return output;
      }
    }

    // Step 3: Poll until complete or timeout (only for non-terminal states)
    const startTime = Date.now();
    let lastStatus = "";
    let consecutiveErrors = 0;

    while (Date.now() - startTime < SEER_TIMEOUT) {
      if (!autofixState.autofix) {
        output += `Error: Analysis state lost. Please try again by running:\n`;
        output += `\`\`\`\n`;
        output += params.issueUrl
          ? `analyze_issue_with_seer(issueUrl="${params.issueUrl}")`
          : `analyze_issue_with_seer(organizationSlug="${orgSlug}", issueId="${parsedIssueId}")`;
        output += `\n\`\`\`\n`;
        return output;
      }

      // After starting a replacement run, ignore a stale poll that still
      // returns the previous run ID before Sentry switches latest run state.
      const isStalePreviousRun =
        expectedRunId !== undefined &&
        previousRun !== null &&
        expectedRunId !== previousRun.run_id &&
        autofixState.autofix.run_id === previousRun.run_id;

      const status = autofixState.autofix.status;

      // Check if completed (terminal state)
      if (!isStalePreviousRun && isTerminalStatus(status)) {
        output += `## Analysis ${getStatusDisplayName(status)}\n\n`;
        output += getOutputForAutofixRun(autofixState.autofix);

        if (status !== "completed") {
          output += `\n**Status**: ${status}\n`;
          output += getFailureReasonGuidance(
            autofixState.autofix.failure_reason,
            autofixState.autofix.credit_denial_reason,
            apiService.getSeerAutoReloadUrl(orgSlug),
          );
          output += getHumanInterventionGuidance(status);
        }

        return output;
      }

      // Update status if changed
      if (!isStalePreviousRun && status !== lastStatus) {
        const activeTodo = getActiveAutofixTodo(autofixState.autofix);
        if (activeTodo) {
          output += `Processing: ${activeTodo}...\n`;
        }
        lastStatus = status;
      }

      // Wait before next poll
      // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
      await sleep(SEER_POLLING_INTERVAL, context.signal);

      // Refresh state with error handling
      try {
        // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
        autofixState = await retryWithBackoff(
          () =>
            apiService.getAutofixState({
              organizationSlug: orgSlug,
              issueId: parsedIssueId,
            }),
          {
            maxRetries: SEER_MAX_RETRIES,
            initialDelay: SEER_INITIAL_RETRY_DELAY,
            signal: context.signal,
            shouldRetry: (error) => {
              // Retry on server errors (5xx) or non-API errors (network issues)
              return (
                error instanceof ApiServerError || !(error instanceof ApiError)
              );
            },
          },
        );
        consecutiveErrors = 0; // Reset error counter on success
      } catch (error) {
        consecutiveErrors++;

        // If we've had too many consecutive errors, give up
        if (consecutiveErrors >= 3) {
          output += `\n## Error During Analysis\n\n`;
          output += `Unable to retrieve analysis status after multiple attempts.\n`;
          output += `Error: ${error instanceof Error ? error.message : String(error)}\n\n`;
          output += `You can check the status later by running the same command again:\n`;
          output += `\`\`\`\n`;
          output += params.issueUrl
            ? `analyze_issue_with_seer(issueUrl="${params.issueUrl}")`
            : `analyze_issue_with_seer(organizationSlug="${orgSlug}", issueId="${parsedIssueId}")`;
          output += `\n\`\`\`\n`;
          return output;
        }

        // Log the error but continue polling
        output += `Temporary error retrieving status (attempt ${consecutiveErrors}/3), retrying...\n`;
      }
    }

    // Show current progress
    if (autofixState.autofix) {
      output += `**Current Status**: ${getStatusDisplayName(autofixState.autofix.status)}\n\n`;
      output += getOutputForAutofixRun(autofixState.autofix);
    }

    // Timeout reached
    output += `\n## Analysis Timed Out\n\n`;
    output += `The analysis is taking longer than expected (>${SEER_TIMEOUT / 1000}s).\n\n`;

    output += `\nYou can check the status later by running the same command again:\n`;
    output += `\`\`\`\n`;
    output += params.issueUrl
      ? `analyze_issue_with_seer(issueUrl="${params.issueUrl}")`
      : `analyze_issue_with_seer(organizationSlug="${orgSlug}", issueId="${parsedIssueId}")`;
    output += `\n\`\`\`\n`;

    return output;
  },
});
