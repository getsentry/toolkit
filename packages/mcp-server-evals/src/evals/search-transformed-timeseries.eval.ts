import { describeEval } from "vitest-evals/legacy";
import { FIXTURES, McpToolCallTaskRunner } from "./utils";
import { StructuredOutputScorer } from "./utils/structuredOutputScorer";

const noTransformations = (value: unknown) =>
  value === undefined || (Array.isArray(value) && value.length === 0);

const omitted = (value: unknown) => value === undefined || value === null;

interface TimeSeriesCase {
  request: string;
  tool: "search_logs" | "search_traces" | "search_metrics";
  query: RegExp;
  axes: Array<{
    yAxis: string | RegExp;
    transformations: (string | RegExp)[] | typeof noTransformations;
  }>;
}

const cases: TimeSeriesCase[] = [
  {
    request:
      "Chart the hourly count of error logs. If a bucket is missing, carry the last observed value forward.",
    tool: "search_logs",
    query: /^severity:(?:error|"error"|\[error\])$/,
    axes: [{ yAxis: "count()", transformations: ["fill(locf)"] }],
  },
  {
    request:
      "Chart hourly p95 duration for spans matching `span.op:http.server`. Show the raw p95 first. On a second series for the same p95, linearly interpolate missing values, then apply a five-bucket simple moving average.",
    tool: "search_traces",
    query: /^span\.op:(?:http\.server|"http\.server")$/,
    axes: [
      { yAxis: "p95(span.duration)", transformations: noTransformations },
      {
        yAxis: "p95(span.duration)",
        transformations: ["fill(linear)", /^smooth\(sma,\s*5\)$/],
      },
    ],
  },
  {
    request:
      "Chart hourly sums of the `checkout.requests` counter metric with unit `none` in production. Apply a three-bucket simple moving average first, then fill any remaining gaps with zero.",
    tool: "search_metrics",
    query: /^environment:(?:production|"production")$/,
    axes: [
      {
        yAxis: /^sum\(value,\s*checkout\.requests,\s*counter,\s*none\)$/,
        transformations: [/^smooth\(sma,\s*3\)$/, "fill(zero)"],
      },
    ],
  },
];

const run = McpToolCallTaskRunner(undefined, {
  maxSteps: 1,
  executeTools: false,
});

describeEval("search-transformed-timeseries", {
  data: async () =>
    cases.map(({ request, tool, query, axes }) => ({
      input: `In the Sentry organization ${FIXTURES.organizationSlug}, for the last 24 hours: ${request}`,
      expected: {
        toolCalls: [
          {
            name: tool,
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              query,
              period: /^(?:24h|1d)$/,
              fields: omitted,
              sort: omitted,
              timeSeries: { interval: "1h", axes },
            },
          },
        ],
      },
    })),
  task: async (input) => {
    const { toolCalls } = await run(input);
    return { result: JSON.stringify({ toolCalls }), toolCalls };
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  threshold: 1,
  timeout: 90000,
});
