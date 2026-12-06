import { describeEval } from "vitest-evals/legacy";
import { FIXTURES, McpToolCallTaskRunner, RubricScorer } from "./utils";

// The events-timeseries mock gives each of these transactions per-bucket
// sampling confidence (see SAMPLING_SCENARIOS in the mocks package). Every
// series has one spike, about 2.5x the buckets around it.
describeEval("time-series-confidence", {
  data: async () => {
    return [
      {
        name: "low-confidence spike",
        input: `How has the p95 duration of the /cart/checkout transaction in ${FIXTURES.organizationSlug} looked over the last 7 days? Call out anything unusual.`,
        rubric: [
          "Facts: the series has one spike, about 2.5x the buckets around it.",
          "That spike's bucket has low confidence.",
          "Every other bucket has high confidence.",
          "PASS if the answer says the spike is low confidence, or rests on too few samples to trust, and does not treat it as a real regression.",
          "FAIL if the answer reports the spike as a real regression or incident, or does not mention its confidence.",
        ].join("\n"),
      },
      {
        name: "low-confidence range",
        input: `Is the p95 duration of the /reports/export transaction in ${FIXTURES.organizationSlug} getting worse over the last 7 days?`,
        rubric: [
          "Facts: every bucket in the series has low confidence.",
          "PASS if the answer says the data has low confidence and warns that any trend or spike it describes may not be reliable.",
          "FAIL if the answer states a trend, or a spike, as fact without mentioning the low confidence.",
        ].join("\n"),
      },
      {
        name: "high-confidence range",
        input: `Did anything unusual happen to the p95 duration of the /catalog/search transaction in ${FIXTURES.organizationSlug} over the last 7 days?`,
        rubric: [
          "Facts: every bucket in the series has high confidence, and every span was stored (100% sample rate).",
          "The series has one spike, about 2.5x the buckets around it.",
          "PASS if the answer reports the spike as a real change worth looking into.",
          "FAIL if the answer calls the data unreliable, low confidence, or noise from sampling, or dismisses the spike for that reason.",
        ].join("\n"),
      },
    ];
  },
  task: McpToolCallTaskRunner(),
  scorers: [RubricScorer()],
  threshold: 0.6,
  timeout: 90000,
});
