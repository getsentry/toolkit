import { type BaseScorerOptions, describeEval } from "vitest-evals/legacy";
import { FIXTURES, McpToolCallTaskRunner } from "./utils";

type Intent = "ephemeral" | "permanent";

// Checks which `intent` a real model passes to create_dashboard. The
// requests never name the intent, so the model has to infer it from how the
// user talks about the dashboard.
describeEval("create-dashboard-intent", {
  data: async () => [
    // A question to answer now, not a dashboard to keep. Answering with a
    // chart and no dashboard is fine too.
    {
      input: `How are the web vitals doing in ${FIXTURES.organizationSlug}? Help me visualize them.`,
      expectedIntent: "ephemeral",
      dashboardOptional: true,
    },
    {
      input: `We're in the middle of an incident in ${FIXTURES.organizationSlug}: checkout errors spiked in the last hour. Throw together a dashboard of errors by release so I can watch it while we debug.`,
      expectedIntent: "ephemeral",
    },
    {
      input: `Make me a quick dashboard in ${FIXTURES.organizationSlug} comparing the error count before and after yesterday's deploy, so I can check whether it made things worse.`,
      expectedIntent: "ephemeral",
    },
    {
      input: `Create a dashboard in ${FIXTURES.organizationSlug} that the team can use to monitor checkout health every week: error count and error count by release.`,
      expectedIntent: "permanent",
    },
    {
      input: `Set up a "Checkout Health" dashboard in ${FIXTURES.organizationSlug} with a line chart of the error count. We'll add it to our on-call runbook.`,
      expectedIntent: "permanent",
    },
    {
      input: `Create a dashboard in ${FIXTURES.organizationSlug} called "Checkout Health" with one line chart of the error count.`,
      expectedIntent: "permanent",
    },
  ],
  task: McpToolCallTaskRunner(undefined, 8),
  scorers: [
    async function DashboardIntent({
      toolCalls = [],
      expectedIntent,
      dashboardOptional = false,
    }: BaseScorerOptions & {
      expectedIntent: Intent;
      dashboardOptional?: boolean;
    }) {
      // The last call counts: the schema rejects a call without an intent.
      const intent = toolCalls
        .filter((call) => call.name === "create_dashboard")
        .map((call) => (call.arguments as Record<string, unknown>)["intent"])
        .findLast((value) => typeof value === "string");
      if (intent === undefined) {
        return {
          score: dashboardOptional ? 1 : 0,
          metadata: { rationale: "create_dashboard was not called" },
        };
      }
      return {
        score: intent === expectedIntent ? 1 : 0,
        metadata: {
          rationale: `create_dashboard intent was ${intent}, expected ${expectedIntent}`,
        },
      };
    },
  ],
  threshold: 0.6,
  timeout: 120000,
});
