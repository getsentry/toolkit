import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { getServerContext } from "../../test-setup";
import searchLogs, { searchLogsOutputSchema } from "./search-logs";
import searchMetrics, { searchMetricsOutputSchema } from "./search-metrics";
import searchTraces, { searchTracesOutputSchema } from "./search-traces";

const endpoint =
  "https://sentry.io/api/0/organizations/test-org/events-timeseries/";
const transformations = ["fill(locf)", "smooth(sma,2)"];
const timestamp = Date.UTC(2025, 0, 15);
const bucket = { timestamp, incomplete: false, filled: false, smoothed: false };
const context = getServerContext({
  availableToolNames: new Set(["render_sentry_chart"]),
});

function searchArgs(yAxis: string) {
  return {
    organizationSlug: "test-org",
    query: "",
    period: "24h",
    timeSeries: {
      interval: "1h",
      axes: [
        { yAxis },
        { yAxis, transformations },
        { yAxis, transformations: ["smooth(sma,2)", "fill(locf)"] },
      ],
    },
  };
}

describe("explicit transformed time-series searches", () => {
  beforeEach(() => {
    for (const key of [
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "OPENROUTER_API_KEY",
    ]) {
      vi.stubEnv(key, "");
    }
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([
    {
      tool: searchTraces,
      outputSchema: searchTracesOutputSchema,
      dataset: "spans",
      page: "traces",
      yAxis: "avg(span.duration)",
      unit: "millisecond",
      query: "span.op:http.server",
    },
    {
      tool: searchLogs,
      outputSchema: searchLogsOutputSchema,
      dataset: "logs",
      page: "logs",
      yAxis: "count()",
      unit: null,
      query: "timeout waiting for upstream",
    },
    {
      tool: searchMetrics,
      outputSchema: searchMetricsOutputSchema,
      dataset: "tracemetrics",
      page: "metrics",
      yAxis:
        "sum_if(`environment:[production,staging]`,value,requests,counter,none)",
      unit: null,
      query: "",
    },
  ])(
    "runs $tool.name without a provider and preserves positional axes",
    async ({ tool, outputSchema, dataset, page, yAxis, unit, query }) => {
      const requests: URLSearchParams[] = [];
      const meta = { interval: 3_600_000, valueUnit: unit };
      mswServer.use(
        http.get(endpoint, ({ request }) => {
          requests.push(new URL(request.url).searchParams);
          if (dataset === "spans" && requests.length === 1) {
            return new HttpResponse(null, { status: 503 });
          }
          return HttpResponse.json({
            timeSeries: [
              {
                yAxis,
                meta,
                values: [{ timestamp, value: 0, incomplete: false }],
              },
              {
                yAxis,
                meta,
                values: [
                  { ...bucket, value: null },
                  {
                    ...bucket,
                    timestamp: timestamp + meta.interval,
                    value: 4,
                    filled: true,
                    smoothed: true,
                  },
                  {
                    ...bucket,
                    timestamp: timestamp + 2 * meta.interval,
                    value: 20,
                    incomplete: true,
                    incompleteReason: "INGESTION_PENDING",
                  },
                ],
              },
              {
                yAxis,
                meta,
                values: [{ ...bucket, value: 3, smoothed: true }],
              },
            ],
          });
        }),
      );

      const args = { ...searchArgs(yAxis), query };
      const result = await tool.handler(
        z.object(tool.inputSchema).parse(args),
        context,
      );
      const output = outputSchema.parse(result.structuredContent);
      expect(requests).toHaveLength(dataset === "spans" ? 2 : 1);
      for (const params of requests) {
        expect(params.get("dataset")).toBe(dataset);
        expect(params.get("query")).toBe(query);
        expect(params.get("project")).toBe("-1");
        expect(params.get("statsPeriod")).toBe("24h");
        expect(params.get("interval")).toBe("1h");
        expect(params.getAll("yAxis")).toEqual([yAxis, yAxis, yAxis]);
        expect(params.getAll("transformations[0]")).toEqual([]);
        expect(params.getAll("transformations[1]")).toEqual(transformations);
        expect(params.getAll("transformations[2]")).toEqual([
          "smooth(sma,2)",
          "fill(locf)",
        ]);
      }

      expect(output.resultType).toBe("timeSeries");
      const timeSeries = output.timeSeries;
      if (!timeSeries || !("series" in timeSeries))
        throw new Error("Expected transformed series");
      const [raw, transformed, reversed] = timeSeries.series;
      expect(raw?.buckets[0]?.value).toBe(0);
      expect(transformed).toMatchObject({
        yAxis,
        transformations,
        valueUnit: unit,
        intervalMs: 3_600_000,
        maximumBucket: {
          time: "2025-01-15T01:00:00.000Z",
          value: 4,
          derivedFromTransformedValues: true,
        },
        buckets: [
          { value: null, filled: false, smoothed: false },
          { value: 4, filled: true, smoothed: true },
          {
            value: 20,
            incomplete: true,
            incompleteReason: "INGESTION_PENDING",
          },
        ],
      });
      expect(transformed).not.toHaveProperty("total");
      expect(reversed).toMatchObject({
        transformations: ["smooth(sma,2)", "fill(locf)"],
        buckets: [{ value: 3 }],
      });
      expect(output.suggestedActions).toEqual([]);
      const url = new URL(output.url);
      expect(url.pathname).toBe(`/explore/${page}/`);
      expect(url.searchParams.get("interval")).toBe("1h");
      expect(url.searchParams.get("project")).toBe("-1");
      expect(url.searchParams.get("statsPeriod")).toBe("24h");
      const metricQueries = url.searchParams
        .getAll("metric")
        .map((value) => JSON.parse(value));
      if (page === "metrics") {
        expect(metricQueries.map(({ metric }) => metric)).toEqual(
          Array.from({ length: 3 }, () => ({
            name: "requests",
            type: "counter",
            unit: "none",
          })),
        );
      }
      const visualizes =
        page === "metrics"
          ? metricQueries.flatMap(({ aggregateFields }) => aggregateFields)
          : url.searchParams
              .getAll("aggregateField")
              .map((value) => JSON.parse(value));
      expect(visualizes).toEqual([
        { yAxes: [yAxis] },
        { yAxes: [yAxis], transformations },
        { yAxes: [yAxis], transformations: ["smooth(sma,2)", "fill(locf)"] },
      ]);
    },
  );

  it("retains comparison values and flags when Sentry returns them", async () => {
    mswServer.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          timeSeries: [
            {
              yAxis: "count()",
              meta: { interval: 3_600_000 },
              values: [
                {
                  ...bucket,
                  value: null,
                  comparisonValue: 6,
                  comparisonFilled: true,
                  comparisonSmoothed: false,
                },
                {
                  ...bucket,
                  timestamp: timestamp + 3_600_000,
                  value: 4,
                  comparisonValue: null,
                  comparisonFilled: false,
                  comparisonSmoothed: false,
                },
              ],
            },
          ],
        }),
      ),
    );
    const args = {
      ...searchArgs("count()"),
      timeSeries: { axes: [{ yAxis: "count()", transformations }] },
    };
    const result = await searchTraces.handler(
      z.object(searchTraces.inputSchema).parse(args),
      context,
    );
    const output = searchTracesOutputSchema.parse(result.structuredContent);
    expect(new URL(output.url).searchParams.get("interval")).toBe("1h");
    expect(output.timeSeries).toMatchObject({
      requestedInterval: null,
      series: [
        {
          buckets: [
            {
              value: null,
              comparisonValue: 6,
              comparisonFilled: true,
              comparisonSmoothed: false,
            },
            {
              value: 4,
              comparisonValue: null,
              comparisonFilled: false,
              comparisonSmoothed: false,
            },
          ],
        },
      ],
    });
  });

  it.each([
    {
      response: HttpResponse.json(
        {
          detail:
            "Timeseries transformations are not enabled for this organization",
        },
        { status: 400 },
      ),
      message: /not enabled for this organization/,
    },
    {
      response: HttpResponse.json({
        timeSeries: [
          {
            yAxis: "count()",
            groupBy: [{ key: "release", value: "1.0" }],
            meta: { interval: 3_600_000 },
            values: [],
          },
        ],
      }),
      message: /grouped or mismatched axes/,
    },
    {
      response: HttpResponse.json({
        timeSeries: [
          {
            yAxis: "count()",
            meta: { interval: 3_600_000 },
            values: [{ timestamp, value: 4, incomplete: false }],
          },
        ],
      }),
      message: /without transformation flags/,
    },
  ])(
    "surfaces an actionable error ($message)",
    async ({ response, message }) => {
      mswServer.use(http.get(endpoint, () => response));
      const args = searchArgs("count()");
      args.timeSeries.axes = [{ yAxis: "count()", transformations }];
      await expect(
        searchLogs.handler(
          z.object(searchLogs.inputSchema).parse(args),
          context,
        ),
      ).rejects.toThrow(message);
    },
  );
});
