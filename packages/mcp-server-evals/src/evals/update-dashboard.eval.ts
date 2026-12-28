import { describeEval } from "vitest-evals/legacy";
import { FIXTURES, NoOpTaskRunner, ToolPredictionScorer } from "./utils";

describeEval("update-dashboard", {
  data: async () => {
    return [
      {
        input: `Rename dashboard 101 in Sentry for '${FIXTURES.organizationSlug}' to 'Checkout Health'. Respond with **only** the dashboard URL and no other text.`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "update_dashboard",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              regionUrl: "https://us.sentry.io",
              dashboardIdOrTitle: "101",
              title: "Checkout Health",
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
