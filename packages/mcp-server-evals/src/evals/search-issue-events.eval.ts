import { describeEval } from "vitest-evals/legacy";
import { FIXTURES, NoOpTaskRunner, ToolPredictionScorer } from "./utils";

// Note: This eval requires OPENROUTER_API_KEY to be set in the environment
// The search_issue_events tool runs the query as written, so the caller writes
// Sentry search syntax
describeEval("search-issue-events", {
  data: async () => {
    return [
      // Core test: Basic time-based filtering within an issue
      {
        input: `Show me events from the last hour in issue ${FIXTURES.issueId} in ${FIXTURES.organizationSlug}`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "search_issue_events",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              issueId: FIXTURES.issueId,
              period: "1h",
            },
          },
        ],
      },
      // Core test: Environment and release filtering
      {
        input: `Find production events with release v1.0 in issue ${FIXTURES.issueId} in ${FIXTURES.organizationSlug}`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "search_issue_events",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              issueId: FIXTURES.issueId,
              query: "environment:production release:v1.0",
            },
          },
        ],
      },
      // Core test: User-specific filtering
      {
        input: `Show me events affecting user alice@example.com in issue ${FIXTURES.issueId} in ${FIXTURES.organizationSlug}`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "search_issue_events",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              issueId: FIXTURES.issueId,
              query: "user.email:alice@example.com",
            },
          },
        ],
      },
      // Core test: Trace ID filtering
      {
        input: `Find events with trace ID abc123 in issue ${FIXTURES.issueId} in ${FIXTURES.organizationSlug}`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "search_issue_events",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              issueId: FIXTURES.issueId,
              query: "trace:abc123",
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
