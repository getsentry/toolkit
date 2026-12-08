import toolDefinitions from "@sentry/mcp-core/toolDefinitions";
import { getOpenRouterModel } from "@sentry/mcp-core/internal/agents/openrouter-provider";
import { parseSearch } from "@sentry/search-syntax/parser";
import { generateObject } from "ai";
import { describeEval } from "vitest-evals";
import {
  createTaskHarness,
  defineEvalCases,
  type EvalCase,
  StructuredOutputJudge,
} from "./utils";
import { z } from "zod";
import "../setup-env";

// The search tools run every query as written, so the caller has to write
// valid Sentry search syntax on the first try. Each case gives a model only
// one tool's definition (its description and input schema, as tools/list
// sends them) and a task, and checks the query it writes: it must parse, use
// the filters the task names, and leave no loose words unless the case allows
// them.

interface SyntaxCase {
  tool: string;
  task: string;
  /** Patterns the query must match, such as a key:value filter. */
  required: RegExp[];
  /** Patterns the query must not match, such as OR in issue search. */
  forbidden?: RegExp[];
  /** Bare words are valid when the task asks for text in the message. */
  allowFreeText?: boolean;
  /** Sentry only parses key://pattern// as a regex on logs. */
  allowRegex?: boolean;
}

const CASES: Record<string, SyntaxCase> = {
  "search_errors: TypeErrors in production for release 2.4.0": {
    tool: "search_errors",
    task: "Find TypeError exceptions in production for release 2.4.0.",
    required: [
      /error\.type:"?TypeError/,
      /environment:"?production/,
      /release:"?2\.4\.0/,
    ],
  },
  "search_errors: checkout errors since a date": {
    tool: "search_errors",
    task: "Find errors on the /api/checkout transaction since 2026-01-01.",
    required: [/transaction:"?\/api\/checkout/, /timestamp:>=?"?2026-01-01/],
  },
  "search_logs: error and fatal logs about timeouts": {
    tool: "search_logs",
    task: "Find error or fatal logs that mention timeout.",
    required: [/severity:\[(error,fatal|fatal,error)\]/, /timeout/],
    allowFreeText: true,
    allowRegex: true,
  },
  "search_traces: slow database spans": {
    tool: "search_traces",
    task: "Find database spans slower than 500 milliseconds.",
    required: [/span\.op:"?db/, /span\.duration:>=?"?500(ms)?/],
  },
  "search_traces: LLM calls to one model": {
    tool: "search_traces",
    task: "Find LLM calls that used the gpt-4o model.",
    required: [/gen_ai\.request\.model:"?\*?gpt-4o/],
  },
  "search_metrics: request duration in production": {
    tool: "search_metrics",
    task: "Find http.request.duration metric samples from production.",
    required: [/environment:"?production/],
  },
  "search_profiles: checkout profiles": {
    tool: "search_profiles",
    task: "Find profiles for the /api/checkout transaction in release 1.2.3.",
    required: [/transaction:"?\/api\/checkout/, /release:"?1\.2\.3/],
  },
  "search_issues: my new unresolved issues": {
    tool: "search_issues",
    task: "Find unresolved issues assigned to me that were first seen in the last day.",
    required: [/is:unresolved/, /assigned:me/, /firstSeen:-(24h|1d)/],
    forbidden: [/\bOR\b/, /\(/],
  },
  "search_issues: error or fatal issues in production": {
    tool: "search_issues",
    task: "Find error or fatal level issues in production.",
    required: [
      /level:\[(error,fatal|fatal,error)\]/,
      /environment:"?production/,
    ],
    forbidden: [/\bOR\b/, /\(/],
  },
  "search_issue_events: one user's production events": {
    tool: "search_issue_events",
    task: "Find events of issue PROJECT-123 for user alice@example.com in production.",
    required: [/user\.email:"?alice@example\.com/, /environment:"?production/],
  },
};

type ParsedToken = { type?: unknown; text?: unknown; inner?: unknown };

function hasLooseWords(tokens: readonly unknown[]): boolean {
  return tokens.some((token) => {
    const { type, text, inner } = token as ParsedToken;
    if (type === "freeText" && typeof text === "string" && text.trim()) {
      // A quoted phrase is a deliberate text match, not a loose word.
      return !/^"[^"]*"$/.test(text.trim());
    }
    return Array.isArray(inner) && hasLooseWords(inner);
  });
}

function validQuery(testCase: SyntaxCase) {
  return (value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return false;
    const tokens = parseSearch(value, {
      config: { allowRegex: testCase.allowRegex ?? false },
    });
    if (!tokens) return false;
    if (!testCase.allowFreeText && hasLooseWords(tokens)) return false;
    return (
      testCase.required.every((pattern) => pattern.test(value)) &&
      !(testCase.forbidden ?? []).some((pattern) => pattern.test(value))
    );
  };
}

function definitionOf(name: string) {
  const tool = toolDefinitions.find((definition) => definition.name === name);
  if (!tool) throw new Error(`No tool definition for ${name}`);
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
}

const cases: EvalCase[] = Object.entries(CASES).map(([input, testCase]) => ({
  input,
  expected: { query: validQuery(testCase) },
}));

describeEval(
  "search-query-syntax",
  {
    harness: createTaskHarness("search-query-syntax", async (input) => {
      const testCase = CASES[input];
      if (!testCase) throw new Error(`No case for eval input: ${input}`);
      const { object } = await generateObject({
        model: getOpenRouterModel(),
        schema: z.object({
          query: z.string().describe("The query argument you would pass"),
        }),
        system: [
          "You call one Sentry MCP tool. Its definition, as the server sends it, is below.",
          "Write the query argument for a single call that does the task. The query runs exactly as written, with no translation.",
          JSON.stringify(definitionOf(testCase.tool), null, 2),
        ].join("\n\n"),
        prompt: `Organization: sentry-mcp-evals.\nTask: ${testCase.task}`,
      });
      if (!validQuery(testCase)(object.query)) {
        // The reporter shows only the score, so print what the model sent.
        console.log(
          `search-query-syntax: ${input} wrote ${JSON.stringify(object.query)}`,
        );
      }
      return { result: JSON.stringify({ query: object.query }) };
    }),
    judges: [StructuredOutputJudge({ match: "fuzzy" })],
    judgeThreshold: 0.6,
  },
  (it) => defineEvalCases(it, cases),
);
