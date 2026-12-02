import type { AgentFeedback } from "@sentry/mcp";
import { captureAgentFeedback, createFeedbackTool } from "@sentry/mcp";
import { z } from "zod";
import { UserInputError } from "../../errors";
import { defineTool } from "../../internal/tool-helpers/define";
import { FEEDBACK_TOOL_NAME } from "../../internal/tool-helpers/feedback-suggestion";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ALL_SKILLS } from "../../skills";
import { scrubSensitiveText } from "../../telem/sentry";

const { config } = createFeedbackTool({
  name: FEEDBACK_TOOL_NAME,
  serverName: "Sentry MCP",
  description:
    "Report friction with the Sentry MCP server to its maintainers (not the user's Sentry organization): a missing tool, a tool that failed or returned wrong data, a confusing tool, or an idea. Call it at most once per task, only when a Sentry MCP tool was missing, failed, or got in the way. Skip it if the task went fine or did not need Sentry; never use it to log progress or to test it. Do not include secrets or personal data.",
});

export default defineTool({
  name: FEEDBACK_TOOL_NAME,
  title: "Submit Feedback to Sentry Team",
  description: config.description,
  inputSchema: config.inputSchema,
  outputSchema: z.object(config.outputSchema),
  skills: ALL_SKILLS,
  requiredScopes: [],
  annotations: config.annotations,
  async handler(params, context) {
    // `AgentFeedback.toolName` lacks `| undefined`, which exactOptionalPropertyTypes rejects.
    // Drop the cast once getsentry/sentry-javascript#27035 ships.
    const result = captureAgentFeedback(params as AgentFeedback, {
      scrub: scrubSensitiveText,
      ...(context.clientFamily ? { clientName: context.clientFamily } : {}),
      ...(context.userId ? { userId: context.userId } : {}),
    });
    if (!result.ok) {
      throw new UserInputError(result.error);
    }

    return structuredResult({ feedbackId: result.feedbackId });
  },
});
