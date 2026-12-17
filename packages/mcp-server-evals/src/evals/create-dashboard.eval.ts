import { describeEval } from "vitest-evals/legacy";
import { FIXTURES, NoOpTaskRunner, ToolPredictionScorer } from "./utils";

describeEval("create-dashboard", {
  data: async () => {
    return [
      {
        input: `Create a dashboard in Sentry for '${FIXTURES.organizationSlug}' called 'Checkout Health' with one line chart of the error count. Respond with **only** the dashboard URL and no other text.`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "create_dashboard",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              regionUrl: "https://us.sentry.io",
              title: "Checkout Health",
              intent: "permanent",
              widgets: [
                {
                  title: "Errors",
                  displayType: "line",
                  widgetType: "error-events",
                  aggregates: ["count()"],
                },
              ],
            },
          },
        ],
      },
    ];
  },
  task: NoOpTaskRunner(),
  scorers: [ToolPredictionScorer()],
  threshold: 0.6,
  timeout: 30000,
});
