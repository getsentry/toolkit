import {
  ToolCallScorer,
  type ToolCallScorerOptions,
} from "vitest-evals/legacy";

export const ATTRIBUTE_WRITE_TOOLS = [
  "update_attribute",
  "delete_attribute_context",
];

/**
 * Checks that the expected tools were called in order. Only the last attribute
 * write counts: a call the schema rejects changes nothing, and the model may
 * fix its arguments and call again. Calling a write tool the case doesn't
 * expect fails, even if the right one is called too.
 */
export async function LastWriteToolCallScorer({
  toolCalls = [],
  expectedTools = [],
  ...options
}: ToolCallScorerOptions) {
  const writes = toolCalls.filter(({ name }) =>
    ATTRIBUTE_WRITE_TOOLS.includes(name),
  );
  const wrongWrite = writes.find(
    (call) => !expectedTools.some(({ name }) => name === call.name),
  );
  if (wrongWrite) {
    return {
      score: 0,
      metadata: { rationale: `${wrongWrite.name} was called` },
    };
  }
  return await ToolCallScorer({ ordered: true, params: "fuzzy" })({
    ...options,
    expectedTools,
    toolCalls: toolCalls.filter(
      (call) => !writes.includes(call) || call === writes.at(-1),
    ),
  });
}
