import { describeEval } from "vitest-evals";
import {
  createTaskHarness,
  defineEvalCases,
  type EvalCase,
  FIXTURES,
  McpToolCallTaskRunner,
  ToolCallJudge,
} from "./utils";

// render_sentry_chart rejects issue filters, so an issue trend question must
// land on render_issue_chart.
const cases: EvalCase[] = [
  {
    input: `How is CLOUDFLARE-MCP-41 in ${FIXTURES.organizationSlug} trending this week?`,
    expectedTools: [
      {
        name: "render_issue_chart",
        arguments: {
          organizationSlug: FIXTURES.organizationSlug,
          issueId: "CLOUDFLARE-MCP-41",
          period: "7d",
        },
      },
    ],
  },
  {
    input: `Chart the events and affected users of PERF-N1-001 in ${FIXTURES.organizationSlug}.`,
    expectedTools: [
      {
        name: "render_issue_chart",
        arguments: {
          organizationSlug: FIXTURES.organizationSlug,
          issueId: "PERF-N1-001",
        },
      },
    ],
  },
];

describeEval(
  "render-issue-chart",
  {
    harness: createTaskHarness("render-issue-chart", McpToolCallTaskRunner()),
    judges: [ToolCallJudge({ ordered: true, params: "fuzzy" })],
    judgeThreshold: 0.6,
  },
  (it) => defineEvalCases(it, cases, { timeout: 90000 }),
);
