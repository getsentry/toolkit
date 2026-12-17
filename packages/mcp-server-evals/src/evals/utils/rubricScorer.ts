import { getOpenRouterModel } from "@sentry/mcp-core/internal/agents/openrouter-provider";
import { generateObject, type LanguageModel } from "ai";
import type { BaseScorerOptions } from "vitest-evals/legacy";
import { z } from "zod";

interface RubricScorerOptions extends BaseScorerOptions {
  rubric?: string;
}

const verdictSchema = z.object({
  pass: z.boolean(),
  rationale: z.string(),
});

/**
 * Judges the agent's final answer against a pass/fail rubric. The rubric
 * states the facts the tool results held, since the judge sees only the
 * question and the answer. Scores 1 for a pass and 0 for a fail. Skipped when
 * a case has no `rubric`.
 */
export function RubricScorer(model: LanguageModel = getOpenRouterModel()) {
  return async function RubricScorer(opts: RubricScorerOptions) {
    if (!opts.rubric) {
      return {
        score: null,
        metadata: {
          rationale: "Skipped: No rubric defined for this test case",
        },
      };
    }

    const { object } = await generateObject({
      model,
      schema: verdictSchema,
      prompt: [
        "You grade an assistant's answer to a question about Sentry data.",
        "Decide whether the answer passes the rubric. Judge only what the answer says.",
        "",
        "<question>",
        opts.input,
        "</question>",
        "",
        "<answer>",
        opts.output,
        "</answer>",
        "",
        "<rubric>",
        opts.rubric,
        "</rubric>",
      ].join("\n"),
      providerOptions: {
        openai: {
          structuredOutputs: false,
          strictJsonSchema: false,
        },
      },
      experimental_telemetry: {
        isEnabled: true,
        functionId: "rubric_scorer",
      },
    });

    return {
      score: object.pass ? 1 : 0,
      metadata: { rationale: object.rationale },
    };
  };
}
