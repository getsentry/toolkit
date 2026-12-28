import { describeEval } from "vitest-evals/legacy";
import { FIXTURES, McpToolCallTaskRunner } from "./utils";
import { StructuredOutputScorer } from "./utils/structuredOutputScorer";

const noTransformations = (value: unknown) =>
  value === undefined || (Array.isArray(value) && value.length === 0);

const omitted = (value: unknown) => value === undefined || value === null;

function isProductionCheckoutMetricsQuery(value: unknown): boolean {
  if (typeof value !== "string") return false;

  const production = /^environment:(?:production|"production")$/;
  const metricIdentity =
    /^metric\.(?:name:(?:checkout\.requests|"checkout\.requests")|type:(?:counter|"counter")|unit:(?:none|"none"))$/;
  const filters = value.trim().split(/\s+(?:AND\s+)?/);
  return (
    filters.some((filter) => production.test(filter)) &&
    filters.every(
      (filter) => production.test(filter) || metricIdentity.test(filter),
    )
  );
}

interface TimeSeriesCase {
  request: string;
  tool: "search_logs" | "search_traces" | "search_metrics";
  query: RegExp | typeof isProductionCheckoutMetricsQuery;
  axes: Array<{
    yAxis: string | RegExp;
    transformations: (string | RegExp)[] | typeof noTransformations;
  }>;
}

const cases: TimeSeriesCase[] = [
  {
    request:
      "Show me the hourly time series for the count of error logs. If a bucket is missing, carry the last observed value forward.",
    tool: "search_logs",
    query: /^severity:(?:error|"error"|\[error\])$/,
    axes: [{ yAxis: "count()", transformations: ["fill(locf)"] }],
  },
  {
    request:
      "Show me the hourly p95 duration time series for spans matching `span.op:http.server`. Show the raw p95 first. On a second series for the same p95, linearly interpolate missing values, then apply a five-bucket simple moving average.",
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
      "Show me a time series of sums for the `checkout.requests` counter metric with unit `none`. Use `environment:production` as the search query and set the bucket interval to `1h`. Apply a three-bucket simple moving average first, then fill any remaining gaps with zero.",
    tool: "search_metrics",
    query: isProductionCheckoutMetricsQuery,
    axes: [
      {
        yAxis: /^sum\(value,\s*checkout\.requests,\s*counter,\s*none\)$/,
        transformations: [/^smooth\(sma,\s*3\)$/, "fill(zero)"],
      },
    ],
  },
];

const run = McpToolCallTaskRunner();

const promptFor = (request: string) =>
  `In the Sentry organization ${FIXTURES.organizationSlug}, for the last 24 hours: ${request}`;

describeEval("search-transformed-timeseries", {
  data: async () =>
    cases.map(({ request, tool, query, axes }) => ({
      input: promptFor(request),
      expected: {
        name: tool,
        succeeded: true,
        organizationSlug: FIXTURES.organizationSlug,
        query,
        period: /^(?:24h|1d)$/,
        fields: omitted,
        sort: omitted,
        interval: "1h",
        axes,
      },
    })),
  task: async (input) => {
    const { toolCalls } = await run(input);
    const tool = cases.find(
      ({ request }) => promptFor(request) === input,
    )?.tool;
    const call =
      toolCalls.findLast(({ name, succeeded }) => name === tool && succeeded) ??
      toolCalls.findLast(({ name }) => name === tool);
    const { timeSeries, organizationSlug, query, period, fields, sort } =
      call?.arguments ?? {};
    const series =
      typeof timeSeries === "object" && timeSeries !== null ? timeSeries : {};
    return {
      result: JSON.stringify({
        name: call?.name,
        succeeded: call?.succeeded ?? false,
        organizationSlug,
        query,
        period,
        fields,
        sort,
        interval: "interval" in series ? series.interval : undefined,
        axes: "axes" in series ? series.axes : undefined,
      }),
      toolCalls,
    };
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  threshold: 1,
  timeout: 90000,
});
