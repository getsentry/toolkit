import { mcpFeedbackIntegration } from "@sentry/mcp";
import { scrubSensitiveText } from "./sentry";

export const FEEDBACK_TOOL_NAME = "submit_feedback_to_sentry_team";

/**
 * Registers `submit_feedback_to_sentry_team` on every server that
 * `wrapMcpServerWithSentry` wraps, and only when Sentry has a DSN.
 *
 * Error hints are off: tool handlers turn errors into formatted text results,
 * so the SDK cannot tell input, auth, or rate limit errors from bugs. The
 * handlers add `feedbackHint()` themselves for likely bugs.
 */
export function sentryMcpFeedbackIntegration() {
  return mcpFeedbackIntegration({
    name: FEEDBACK_TOOL_NAME,
    serverName: "Sentry MCP",
    description:
      "Report friction with the Sentry MCP server to its maintainers (not the user's Sentry organization): a missing tool, a tool that failed or returned wrong data, a confusing tool, or an idea. Call it at most once per task, only when a Sentry MCP tool was missing, failed, or got in the way. Skip it if the task went fine or did not need Sentry; never use it to log progress or to test it. Do not include secrets or personal data.",
    scrub: scrubSensitiveText,
    errorHints: false,
  });
}
