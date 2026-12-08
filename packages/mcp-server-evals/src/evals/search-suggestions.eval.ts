import { SentryApiService } from "@sentry/mcp-core/api-client";
import { suggestSearchEventsFix } from "@sentry/mcp-core/tools/search-events/agent";
import { suggestSearchIssuesFix } from "@sentry/mcp-core/tools/search-issues/agent";
import { describeEval } from "vitest-evals";
import {
  createTaskHarness,
  defineEvalCases,
  type EvalCase,
  StructuredOutputJudge,
} from "./utils";
import "../setup-env";

// The search tools run every query as written. When Sentry rejects it, or an
// event search matches nothing, the agent suggests a corrected request, shown
// as a hint that never runs. These evals score that hint.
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

const searchEventsSuggestionsCases: EvalCase[] = [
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
];

describeEval(
  "search-events-suggestions",
  {
    harness: createTaskHarness("search-events-suggestions", async (input) => {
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
    }),
    judges: [StructuredOutputJudge({ match: "fuzzy" })],
    judgeThreshold: 0.6,
  },
  (it) => defineEvalCases(it, searchEventsSuggestionsCases),
);

const searchIssuesSuggestionsCases: EvalCase[] = [
  {
    input: "is:unresolved issue.type:cron",
    expected: {
      hint: hintMatching(
        /is:unresolved/,
        /issue\.type:monitor_check_in_failure|issue\.category:cron/,
      ),
    },
  },
];

describeEval(
  "search-issues-suggestions",
  {
    harness: createTaskHarness("search-issues-suggestions", async (input) => {
      const hint = await suggestSearchIssuesFix({
        query: input,
        sort: "date",
        problem:
          "Sentry rejected it as written: Error parsing search query: Invalid type value of 'cron'",
        organizationSlug: "sentry-mcp-evals",
        apiService: new SentryApiService({ accessToken: "test-token" }),
      });
      return { result: JSON.stringify({ hint }) };
    }),
    judges: [StructuredOutputJudge({ match: "fuzzy" })],
    judgeThreshold: 0.6,
  },
  (it) => defineEvalCases(it, searchIssuesSuggestionsCases),
);
