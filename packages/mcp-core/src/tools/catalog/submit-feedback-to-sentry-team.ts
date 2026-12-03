import { captureAgentFeedback } from "@sentry/mcp";
import { z } from "zod";
import { UserInputError } from "../../errors";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ALL_SKILLS } from "../../skills";
import { scrubSensitiveText } from "../../telem/sentry";

export const submitFeedbackToSentryTeamOutputSchema = z.object({
  feedbackId: z
    .string()
    .describe("ID of the feedback sent to the Sentry MCP maintainers."),
});

export default defineTool({
  name: "submit_feedback_to_sentry_team",
  title: "Submit Feedback to Sentry Team",
  description:
    "Report friction with the Sentry MCP server to its maintainers (not the user's Sentry organization): a missing tool, a tool that failed or returned wrong data, a confusing tool, or an idea. Call it at most once per task, only when a Sentry MCP tool was missing, failed, or got in the way. Skip it if the task went fine or did not need Sentry; never use it to log progress or to test it. Do not include secrets or personal data.",
  inputSchema: {
    task: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe("A short phrase naming what the user asked you to do."),
    kind: z
      .enum(["missing", "broken", "confusing", "idea"])
      .describe(
        "missing: no tool could do it; broken: a tool failed or returned something wrong; confusing: a tool or its docs were unclear; idea: a suggestion.",
      ),
    impact: z
      .enum(["blocked", "worked_around", "friction"])
      .describe(
        "blocked: you could not finish; worked_around: you finished another way; friction: you finished, but it was harder than it should be.",
      ),
    description: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .describe(
        "What you tried, including tool calls and any error, and what went wrong.",
      ),
    toolName: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe("The Sentry MCP tool the feedback is about, if any."),
  },
  outputSchema: submitFeedbackToSentryTeamOutputSchema,
  skills: ALL_SKILLS,
  requiredScopes: [],
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context) {
    // Rejects filler descriptions, scrubs tokens and emails, and names the
    // agent and Sentry user ID on the report. @sentry/mcp 11.23.0 types its
    // optional fields without `| undefined`, so unset ones are left out.
    const { toolName, ...report } = params;
    const result = captureAgentFeedback(
      { ...report, ...(toolName ? { toolName } : {}) },
      {
        ...(context.clientFamily ? { clientName: context.clientFamily } : {}),
        ...(context.userId ? { userId: context.userId } : {}),
        scrub: scrubSensitiveText,
      },
    );
    if (!result.ok) {
      throw new UserInputError(result.error);
    }

    return structuredResult({ feedbackId: result.feedbackId });
  },
});
