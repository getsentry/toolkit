import { describeEval } from "vitest-evals/legacy";
import { ToolCallScorer } from "vitest-evals/legacy";
import { searchIssueEventsAgent } from "@sentry/mcp-core/tools/search-issue-events/agent";
import { SentryApiService } from "@sentry/mcp-core/api-client";
import { StructuredOutputScorer } from "./utils/structuredOutputScorer";
import "../setup-env";

// The shared MSW server is already started in setup-env.ts

describeEval("search-issue-events-agent", {
  data: async () => {
    return [
      {
        // Simple time-based query - should NOT require tool calls
        input: "Show me events from the last hour",
        expectedTools: [],
        expected: {
          query: "", // No additional filters beyond issue constraint
          sort: "-timestamp",
          timeRange: { statsPeriod: "1h" },
        },
      },
      {
        // Environment and release filtering - should NOT require tool calls
        input: "Find production events with release v1.0.5",
        expectedTools: [],
        expected: {
          query:
            /environment:production.*release:v1\.0\.5|release:v1\.0\.5.*environment:production/,
          sort: "-timestamp",
        },
      },
      {
        // User-specific filtering - may require whoami if query uses "me"
        input: "Show me events affecting user alice@example.com",
        expectedTools: [],
        expected: {
          query: "user.email:alice@example.com",
          sort: "-timestamp",
        },
      },
      {
        // Query with "me" reference - should require whoami
        input: "Show me events from my user",
        expectedTools: [
          {
            name: "whoami",
            arguments: {},
          },
        ],
        expected: {
          query: /user\.email:test@example\.com|user:test@example\.com/, // Various valid forms
          sort: "-timestamp",
        },
      },
      {
        // Trace ID filtering - should NOT require tool calls
        input: "Find events with trace ID abc123def456",
        expectedTools: [],
        expected: {
          query: "trace:abc123def456",
          sort: "-timestamp",
        },
      },
      {
        // URL pattern filtering - should NOT require tool calls
        input: "Show me events from the /checkout/ page",
        expectedTools: [],
        expected: {
          query: /"url:.*\/checkout\/.*"|url:".*checkout.*"/, // URL pattern with wildcard
          sort: "-timestamp",
        },
      },
      {
        // Combined filters with time range
        input: "Production events from yesterday with the 5.1 release",
        expectedTools: [],
        expected: {
          query:
            /environment:production.*release:|release:.*environment:production/,
          sort: "-timestamp",
          timeRange: { statsPeriod: "24h" },
        },
      },
      {
        // Query that might need field discovery for uncommon tags
        input: "Events where device family is mobile",
        expectedTools: [
          {
            name: "issueEventFields",
            arguments: {},
          },
        ],
        expected: {
          query: /device\.family:mobile|device:mobile/,
          sort: "-timestamp",
        },
      },
      {
        // Explicit filters stay as written, even custom tags the issue's tag
        // list does not include. Renaming terminal_id to device found nothing.
        input: "environment:production store:853 terminal_id:T-100",
        expectedTools: [],
        expected: {
          query: (value: unknown) =>
            typeof value === "string" &&
            ["environment:production", "store:853", "terminal_id:T-100"].every(
              (token) => value.includes(token),
            ) &&
            !value.includes("device:"),
          sort: "-timestamp",
        },
      },
      {
        // A negated filter is not dropped.
        input: "!server_name:web-1 environment:production",
        expectedTools: [],
        expected: {
          query: (value: unknown) =>
            typeof value === "string" &&
            value.includes("!server_name:web-1") &&
            value.includes("environment:production"),
          sort: "-timestamp",
        },
      },
      {
        // A timestamp filter stays in the query.
        input: "environment:production timestamp:>=2026-01-01T00:00:00Z",
        expectedTools: [],
        expected: {
          query: (value: unknown) =>
            typeof value === "string" &&
            value.includes("environment:production") &&
            value.includes("timestamp:>=2026-01-01T00:00:00Z"),
          sort: "-timestamp",
        },
      },
    ];
  },
  task: async (input) => {
    // Create a real API service that will use MSW mocks
    const apiService = new SentryApiService({
      accessToken: "test-token",
    });

    const agentResult = await searchIssueEventsAgent({
      query: input,
      organizationSlug: "sentry-mcp-evals",
      apiService,
    });

    // Return in the format expected by ToolCallScorer
    return {
      result: JSON.stringify(agentResult.result),
      toolCalls: agentResult.toolCalls.map((call) => ({
        name: call.toolName,
        arguments: call.args,
      })),
    };
  },
  scorers: [
    ToolCallScorer(), // Validates tool calls
    StructuredOutputScorer({ match: "fuzzy" }), // Validates the structured query output with flexible matching
  ],
  threshold: 0.6,
  timeout: 30000,
});
