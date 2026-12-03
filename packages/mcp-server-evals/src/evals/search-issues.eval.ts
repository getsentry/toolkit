import { describeEval } from "vitest-evals/legacy";
import { FIXTURES, NoOpTaskRunner, ToolPredictionScorer } from "./utils";

// Note: This eval requires OPENROUTER_API_KEY to be set in the environment
// The search_issues tool runs the query as written, so the caller writes Sentry
// issue search syntax
describeEval("search-issues", {
  data: async () => {
    return [
      // Core test: Basic issue search
      {
        input: `Show me unresolved issues in ${FIXTURES.organizationSlug}`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "search_issues",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              query: "is:unresolved",
            },
          },
        ],
      },
      // Core test: Search with 'me' reference (Sentry resolves `me`)
      {
        input: `Find issues assigned to me in ${FIXTURES.organizationSlug}`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "search_issues",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              query: "assigned:me",
            },
          },
        ],
      },
      // Core test: Project-specific search
      {
        input: `Search for database errors in ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "search_issues",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlugOrId: FIXTURES.projectSlug,
              query: "database",
            },
          },
        ],
      },
      // Core test: Several filters in one query
      {
        input: `Find critical production errors affecting more than 100 users in ${FIXTURES.organizationSlug}`,
        expectedTools: [
          {
            name: "find_organizations",
            arguments: {},
          },
          {
            name: "search_issues",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              query: "level:fatal environment:production userCount:>100",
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
