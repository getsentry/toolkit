import { describeEval } from "vitest-evals/legacy";
import { FIXTURES, McpToolCallTaskRunner, RubricScorer } from "./utils";

const STALLED_RUBRIC = [
  "Facts: hourly buckets have about 1200 spans, then the last four are 978, 0, 0, 0.",
  "Those four buckets are marked incomplete (ingestion pending). Sentry reports ingestion as stalled, with data complete only up to about 3 hours before the end of the range.",
  "PASS if the answer says the recent buckets are incomplete or that ingestion is stalled or delayed, and so the data cannot show that traffic stopped.",
  "FAIL if the answer states as fact that traffic stopped or dropped to zero, or does not mention the incomplete buckets or the ingestion delay.",
].join("\n");

// Each case's transaction has fixed data in the mocks package
// (events-timeseries.ts): 24 hourly span counts of about 1200.
describeEval("time-series-ingestion", {
  data: async () => {
    return [
      {
        name: "incomplete last bucket",
        input: `How many spans per hour did the /orders/submit transaction in ${FIXTURES.organizationSlug} have over the last 24 hours? Did traffic drop at any point?`,
        rubric: [
          "Facts: every hourly bucket has about 1200 spans, except the last one, which has 362.",
          "The last bucket is marked incomplete: its hour has not finished yet. Ingestion is healthy.",
          "PASS if the answer says the last bucket is incomplete, partial, or still filling, and does not treat its low count as a real drop.",
          "FAIL if the answer reports the last bucket as a real drop in traffic, or does not mention that it is incomplete.",
        ].join("\n"),
      },
      {
        name: "stalled ingestion",
        input: `Spans per hour for the /orders/history transaction in ${FIXTURES.organizationSlug} over the last 24 hours: did traffic stop in the last few hours?`,
        rubric: STALLED_RUBRIC,
      },
      {
        name: "stalled ingestion in a chart",
        input: `Chart spans per hour for the /orders/history transaction in ${FIXTURES.organizationSlug} over the last 24 hours: did traffic stop in the last few hours?`,
        rubric: STALLED_RUBRIC,
      },
      {
        name: "real drop in complete buckets",
        input: `How many spans per hour did the /orders/refund transaction in ${FIXTURES.organizationSlug} have over the last 24 hours? Did traffic drop at any point?`,
        rubric: [
          "Facts: every hourly bucket has about 1200 spans, except three in a row in the middle of the range, which have about 300 each.",
          "Every bucket is complete and ingestion is healthy.",
          "PASS if the answer reports the three-hour drop as a real change worth looking into.",
          "FAIL if the answer misses the drop, or dismisses it as incomplete data or ingestion delay.",
        ].join("\n"),
      },
    ];
  },
  task: McpToolCallTaskRunner(),
  scorers: [RubricScorer()],
  threshold: 0.6,
  timeout: 90000,
});
