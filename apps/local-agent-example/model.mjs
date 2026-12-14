// A scripted stand-in for an LLM, so the example needs no API key and does the
// same thing on every run. Calls still go through the real AI SDK and its telemetry.
import { MockLanguageModelV4 } from "ai/test";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const usage = (i, o) => ({
  inputTokens: {
    total: i,
    noCache: i,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: o, text: o, reasoning: undefined },
});
const toolCall = (id, toolName, input) => ({
  type: "tool-call",
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
});

function toolResults(prompt) {
  return prompt
    .filter((m) => m.role === "tool")
    .flatMap((m) => m.content)
    .filter((p) => p.type === "tool-result");
}

export const model = new MockLanguageModelV4({
  provider: "scripted",
  modelId: "demo-support-model",
  doGenerate: async ({ prompt }) => {
    const results = toolResults(prompt);
    const userText = JSON.stringify(
      prompt.find((m) => m.role === "user")?.content ?? "",
    );
    const orderId = Number(userText.match(/#(\d+)/)?.[1] ?? 1042);
    await sleep(700 + Math.random() * 500);

    if (results.length === 0) {
      return {
        content: [toolCall("call_1", "lookupOrder", { orderId })],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: usage(412, 28),
        warnings: [],
      };
    }
    const order = results[0].output?.value;
    const tracking = results.filter((r) => r.toolName === "trackShipment");
    const lastTracking = tracking.at(-1)?.output;
    const failed = lastTracking && lastTracking.type?.startsWith("error");
    if (tracking.length === 0 || (failed && tracking.length < 3)) {
      return {
        content: [
          toolCall(`call_${results.length + 1}`, "trackShipment", {
            trackingId: order.trackingId,
          }),
        ],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: usage(530 + results.length * 140, 31),
        warnings: [],
      };
    }
    const text = failed
      ? `Sorry, I couldn't reach the carrier to track order #${order.id}. It shipped on ${order.shippedAt}; please try again in a few minutes.`
      : `Order #${order.id} is ${lastTracking.value.status.toLowerCase()} near ${lastTracking.value.location} and should arrive ${lastTracking.value.eta}.`;
    return {
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: undefined },
      usage: usage(690 + results.length * 140, 46),
      warnings: [],
    };
  },
});
