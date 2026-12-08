import { describeEval } from "vitest-evals";
import {
  createTaskHarness,
  defineEvalCases,
  type EvalCase,
  FIXTURES,
  McpToolCallTaskRunner,
  ToolCallJudge,
} from "./utils";

const cases: EvalCase[] = [
  {
    input: `Find issues related to CLOUDFLARE-MCP-41 in ${FIXTURES.organizationSlug}.`,
    expectedTools: [
      {
        name: "find_related_issues",
        arguments: {
          organizationSlug: FIXTURES.organizationSlug,
          issueId: "CLOUDFLARE-MCP-41",
        },
      },
    ],
  },
  {
    input: `Is CLOUDFLARE-MCP-41 in ${FIXTURES.organizationSlug} a duplicate of another issue?`,
    expectedTools: [
      {
        name: "find_related_issues",
        arguments: {
          organizationSlug: FIXTURES.organizationSlug,
          issueId: "CLOUDFLARE-MCP-41",
        },
      },
    ],
  },
];

describeEval(
  "find-related-issues",
  {
    harness: createTaskHarness("find-related-issues", McpToolCallTaskRunner()),
    judges: [ToolCallJudge({ ordered: true, params: "fuzzy" })],
    judgeThreshold: 0.6,
  },
  (it) => defineEvalCases(it, cases, { timeout: 90000 }),
);
