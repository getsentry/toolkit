import { describeEval } from "vitest-evals";
import {
  createTaskHarness,
  defineEvalCases,
  type EvalCase,
  FIXTURES,
  NoOpTaskRunner,
  ToolPredictionJudge,
} from "./utils";

// Note: This eval requires OPENROUTER_API_KEY to be set in the environment
// The dataset search tools (search_errors, search_traces, search_logs, ...) run
// the query as written, so the caller writes Sentry search syntax
const cases: EvalCase[] = [
  // Core test: Basic error event search
  {
    input: `Find database timeouts in ${FIXTURES.organizationSlug} from the last week`,
    expectedTools: [
      {
        name: "find_organizations",
        arguments: {},
      },
      {
        name: "search_errors",
        arguments: {
          organizationSlug: FIXTURES.organizationSlug,
          query: "message:*timeout* message:*database*",
          period: "7d",
        },
      },
    ],
  },
  // Core test: Performance spans search
  {
    input: `Find slow API calls taking over 5 seconds in ${FIXTURES.organizationSlug}`,
    expectedTools: [
      {
        name: "find_organizations",
        arguments: {},
      },
      {
        name: "search_traces",
        arguments: {
          organizationSlug: FIXTURES.organizationSlug,
          query: "span.op:http.client span.duration:>5s",
        },
      },
    ],
  },
  // Core test: Logs search
  {
    input: `Show me error logs from the last hour in ${FIXTURES.organizationSlug}`,
    expectedTools: [
      {
        name: "find_organizations",
        arguments: {},
      },
      {
        name: "search_logs",
        arguments: {
          organizationSlug: FIXTURES.organizationSlug,
          query: "severity:error",
          period: "1h",
        },
      },
    ],
  },
  // Core test: Project-specific search
  {
    input: `Show me authentication errors in ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}`,
    expectedTools: [
      {
        name: "find_organizations",
        arguments: {},
      },
      {
        name: "search_errors",
        arguments: {
          organizationSlug: FIXTURES.organizationSlug,
          projectSlug: FIXTURES.projectSlug,
          query: "message:*auth*",
        },
      },
    ],
  },
  // Core test: Search with 'me' reference
  {
    input: `Show me errors affecting me in ${FIXTURES.organizationSlug}`,
    expectedTools: [
      {
        name: "find_organizations",
        arguments: {},
      },
      {
        name: "whoami",
        arguments: {},
      },
      {
        name: "search_errors",
        arguments: {
          organizationSlug: FIXTURES.organizationSlug,
          query: "user.id:12345",
        },
      },
    ],
  },
];

describeEval(
  "search-events",
  {
    harness: createTaskHarness("search-events", NoOpTaskRunner()),
    judges: [ToolPredictionJudge()],
    judgeThreshold: 0.6,
  },
  (it) => defineEvalCases(it, cases, { timeout: 30000 }),
);
