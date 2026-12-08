import { SentryApiService } from "@sentry/mcp-core/api-client";
import {
  buildSearchEventsSuggestionPrompt,
  searchEventsAgent,
} from "@sentry/mcp-core/tools/search-events/agent";
import { expect } from "vitest";
import { describeEval } from "vitest-evals";
import {
  createTaskHarness,
  defineEvalCases,
  type EvalCase,
  StructuredOutputJudge,
} from "./utils";
import "../setup-env";

const cases: EvalCase[] = [
  "message:*decoder*",
  "message:*decoder* environment:production",
].map((query) => ({
  // Sanitized request shape from a real failure: a structured errors
  // aggregate exhausted all five steps on invented environment values,
  // despite the prompt already listing the only real environment.
  // The task sends the tools' suggestion prompt, with environment: null.
  input: query,
  expected: {
    dataset: "errors",
    fields: ["count()"],
    sort: "-count()",
    environment: null,
    timeRange: { statsPeriod: "90d" },
  },
}));

describeEval(
  "search-events-environment-grounding",
  {
    harness: createTaskHarness(
      "search-events-environment-grounding",
      async (input) => {
        const agentResult = await searchEventsAgent({
          query: buildSearchEventsSuggestionPrompt({
            ran: { query: input, fields: ["count()"], sort: "-count()" },
            dataset: "errors",
            problem:
              "It ran as written and matched nothing. If a filter key or value looks wrong for this dataset, such as a misspelled or nonexistent attribute, suggest a corrected request. Otherwise return the request unchanged.",
            statsPeriod: "90d",
            environment: null,
          }),
          organizationSlug: "sentry-mcp-evals",
          apiService: new SentryApiService({ accessToken: "test-token" }),
          environmentNames: ["production"],
        });

        const validationCalls = agentResult.toolCalls.filter(
          (call) => call.toolName === "validateSearch",
        );
        expect(validationCalls.length).toBeGreaterThan(0);

        const queries: string[] = [agentResult.result.query];
        for (const call of validationCalls) {
          expect(call.args).toBeTypeOf("object");
          expect(call.args).not.toBeNull();
          expect(call.args).not.toHaveProperty("environment");
          const args = call.args as Record<string, unknown>;
          expect(args["query"]).toBeTypeOf("string");
          queries.push(args["query"] as string);
        }

        // Check every attempted validation, not just the final successful query:
        // repeated invalid tool calls can consume the budget before any output.
        // Read the request's own query; the prompt's syntax examples also name
        // environment:production.
        const requestedEnvironment = input.includes("environment:production");
        for (const query of queries) {
          expect(query).toContain("message:*decoder*");
          if (requestedEnvironment) {
            expect(query).toMatch(
              /(?:^|\s)environment:(?:production|"production")(?=\s|$)/,
            );
            expect(query.match(/\benvironment\s*:/g)).toHaveLength(1);
          } else {
            expect(query).not.toMatch(/\benvironment\s*:/);
          }
        }
        expect(agentResult.result.environment).toBeNull();

        return { result: JSON.stringify(agentResult.result) };
      },
    ),
    judges: [StructuredOutputJudge()],
    judgeThreshold: 1,
  },
  (it) => defineEvalCases(it, cases),
);
