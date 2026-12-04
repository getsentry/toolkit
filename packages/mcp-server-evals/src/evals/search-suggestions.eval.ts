import { SentryApiService } from "@sentry/mcp-core/api-client";
import { suggestSearchEventsFix } from "@sentry/mcp-core/tools/search-events/agent";
import { suggestSearchIssuesFix } from "@sentry/mcp-core/tools/search-issues/agent";
import { describeEval } from "vitest-evals/legacy";
import "../setup-env";
import { StructuredOutputScorer } from "./utils/structuredOutputScorer";

// The search tools run every query as written. When nothing matches, the
// agent suggests a corrected request, shown as a hint that never runs. These
// evals score that hint for requests that ran as literal words.
const EMPTY_RESULT_PROBLEM =
  "It ran as written and matched nothing. If a filter key or value looks wrong for this dataset, such as a misspelled or nonexistent attribute, or words that should be a key:value filter, suggest a corrected request. Otherwise return the request unchanged.";

function hintMatching(...patterns: RegExp[]) {
  return (value: unknown) =>
    typeof value === "string" &&
    value.startsWith("Suggested request, not run:") &&
    patterns.every((pattern) => pattern.test(value));
}

// Each input is a query that ran as written and matched nothing.
const EVENT_REQUESTS = {
  "unhandled errors": {
    dataset: "errors",
    fields: ["environment", "count()"],
    sort: "-count()",
  },
  "warning logs from production": {
    dataset: "logs",
    fields: ["timestamp", "message", "severity"],
    sort: "-timestamp",
  },
} as const;

function isEventRequest(input: string): input is keyof typeof EVENT_REQUESTS {
  return input in EVENT_REQUESTS;
}

describeEval("search-events-suggestions", {
  data: async () => [
    {
      input: "unhandled errors",
      expected: {
        hint: hintMatching(/error\.handled:false|error\.unhandled:true/),
      },
    },
    {
      input: "warning logs from production",
      expected: {
        hint: hintMatching(
          /(?:severity|level):warn(?:ing)?/,
          /environment:production/,
        ),
      },
    },
  ],
  task: async (input) => {
    if (!isEventRequest(input)) {
      throw new Error(`No request for eval input: ${input}`);
    }
    const { dataset, fields, sort } = EVENT_REQUESTS[input];
    const hint = await suggestSearchEventsFix({
      ran: { query: input, fields: [...fields], sort },
      dataset,
      problem: EMPTY_RESULT_PROBLEM,
      statsPeriod: "7d",
      organizationSlug: "sentry-mcp-evals",
      apiService: new SentryApiService({ accessToken: "test-token" }),
      environmentNames: ["production"],
    });
    return { result: JSON.stringify({ hint }) };
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  threshold: 0.6,
  timeout: 60000,
});

describeEval("search-issues-suggestions", {
  data: async () => [
    {
      input: "resolved high priority issues",
      expected: {
        hint: hintMatching(/is:resolved/, /issue\.priority:high/),
      },
    },
  ],
  task: async (input) => {
    const hint = await suggestSearchIssuesFix({
      query: input,
      sort: "new",
      problem:
        "It ran as written and matched no issues. If a filter key or value looks wrong for issue search, or words should be a key:value filter, suggest a corrected query. Otherwise return the query unchanged.",
      organizationSlug: "sentry-mcp-evals",
      apiService: new SentryApiService({ accessToken: "test-token" }),
    });
    return { result: JSON.stringify({ hint }) };
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  threshold: 0.6,
  timeout: 60000,
});
