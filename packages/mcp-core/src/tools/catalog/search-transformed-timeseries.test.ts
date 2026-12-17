import { mswServer, projectFixture } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { getServerContext } from "../../test-setup";
import searchErrors, { searchErrorsOutputSchema } from "./search-errors";
import searchLogs, { searchLogsOutputSchema } from "./search-logs";
import searchMetrics, { searchMetricsOutputSchema } from "./search-metrics";
import searchTraces, { searchTracesOutputSchema } from "./search-traces";

const endpoint =
  "https://sentry.io/api/0/organizations/test-org/events-timeseries/";
const droppedEndpoint =
  "https://sentry.io/api/0/organizations/test-org/events-dropped/";
const transformations = ["fill(locf)", "smooth(sma,2)"];
const timestamp = Date.UTC(2025, 0, 15);
const hour = 3_600_000;
const bucket = { timestamp, incomplete: false, filled: false, smoothed: false };
const emptyCountSeries = {
  yAxis: "count()",
  meta: { interval: hour },
  values: [],
};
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

describe("explicit time-series searches", () => {
  beforeEach(() => {
    for (const key of [
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "OPENROUTER_API_KEY",
    ]) {
      vi.stubEnv(key, "");
    }
    mswServer.use(
      http.get(droppedEndpoint, () =>
        HttpResponse.json({
          meta: {
            dataset: "logs",
            start: timestamp,
            end: timestamp + hour,
            interval: hour,
          },
          droppedEvents: [],
          acceptedEvents: [],
        }),
      ),
    );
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
        "count_unique_if(`environment:[production,staging] AND (region:us OR region:eu)`,user.id,requests,counter,none)",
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
      if (!timeSeries) throw new Error("Expected transformed series");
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

  it.each([
    "sum(value)",
    "sum(value,requests,counter,none,extra)",
    "sum_if(foo,value,requests,counter,none)",
    "sum(value,requests,counter,none) + count()",
    "sum(value,requests,typo,none)",
    "equation|sum(value,requests,counter,none) / 60",
  ])("rejects metric axis %s before making a request", async (yAxis) => {
    mswServer.use(
      http.get("https://sentry.io/api/0/projects/test-org/test-project/", () =>
        HttpResponse.json(projectFixture),
      ),
      http.get(endpoint, () => HttpResponse.json({ timeSeries: [] })),
    );
    const onRequest = vi.fn();
    mswServer.events.on("request:start", onRequest);
    try {
      const args = {
        ...searchArgs("sum(value,requests,counter,none)"),
        query: "metric.name:requests metric.type:counter",
        projectSlug: "test-project",
      };
      args.timeSeries.axes = [
        { yAxis: "sum(value,requests,counter,none)" },
        { yAxis, transformations },
      ];
      await expect(
        searchMetrics.handler(
          z.object(searchMetrics.inputSchema).parse(args),
          context,
        ),
      ).rejects.toThrow(/include the metric name, type, and unit/);
      expect(onRequest).not.toHaveBeenCalled();
    } finally {
      mswServer.events.removeListener("request:start", onRequest);
    }
  });

  it.each([{ fields: ["severity"] }, { sort: "-count()" }])(
    "rejects incompatible table parameters %j",
    async (tableParams) => {
      const args = { ...searchArgs("count()"), ...tableParams };
      await expect(
        searchLogs.handler(
          z.object(searchLogs.inputSchema).parse(args),
          context,
        ),
      ).rejects.toThrow(/Omit fields and sort/);
    },
  );

  it.each([
    {
      tool: searchErrors,
      outputSchema: searchErrorsOutputSchema,
      dataset: "errors",
      query: "level:error",
    },
    {
      tool: searchLogs,
      outputSchema: searchLogsOutputSchema,
      dataset: "logs",
      query: "severity:error",
    },
  ])(
    "runs an untransformed $tool.name series as written",
    async ({ tool, outputSchema, dataset, query }) => {
      const requests: URLSearchParams[] = [];
      mswServer.use(
        http.get(endpoint, ({ request }) => {
          requests.push(new URL(request.url).searchParams);
          return HttpResponse.json({
            timeSeries: [
              {
                yAxis: "count()",
                meta: { interval: hour },
                values: [
                  { timestamp, value: 3, incomplete: false },
                  { timestamp: timestamp + hour, value: 7, incomplete: false },
                ],
              },
            ],
          });
        }),
      );

      const result = await tool.handler(
        z.object(tool.inputSchema).parse({
          organizationSlug: "test-org",
          query,
          period: "24h",
          timeSeries: { interval: "1h", axes: [{ yAxis: "count()" }] },
        }),
        context,
      );

      expect(requests).toHaveLength(1);
      const request = requests[0];
      expect(request?.get("dataset")).toBe(dataset);
      expect(request?.get("query")).toBe(query);
      expect(request?.getAll("yAxis")).toEqual(["count()"]);
      expect(request?.get("interval")).toBe("1h");
      expect([...(request?.keys() ?? [])]).not.toContainEqual(
        expect.stringMatching(/^transformations/),
      );
      const output = outputSchema.parse(
        (result as { structuredContent: unknown }).structuredContent,
      );
      expect(output.resultType).toBe("timeSeries");
      const [series] = output.timeSeries?.series ?? [];
      expect(series?.transformations).toEqual([]);
      expect(series?.maximumBucket).toEqual({
        time: new Date(timestamp + hour).toISOString(),
        value: 7,
        derivedFromTransformedValues: false,
        lowConfidence: false,
      });
    },
  );

  it("rejects transformations on the errors dataset", () => {
    expect(() =>
      z.object(searchErrors.inputSchema).parse({
        organizationSlug: "test-org",
        timeSeries: { axes: [{ yAxis: "count()", transformations }] },
      }),
    ).toThrow();
  });

  it("marks low-confidence buckets and a low-confidence maximum", async () => {
    const sampled = (
      offset: number,
      value: number,
      sampling: { confidence: string | null; sampleRate: number },
    ) => ({
      timestamp: timestamp + offset * hour,
      value,
      incomplete: false,
      ...sampling,
    });
    mswServer.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          timeSeries: [
            {
              yAxis: "p95(span.duration)",
              meta: { interval: hour },
              values: [
                sampled(0, 100, { confidence: "high", sampleRate: 0.5 }),
                sampled(1, 900, { confidence: "low", sampleRate: 0.01 }),
                // Null confidence on extrapolated data counts as low.
                sampled(2, 110, { confidence: null, sampleRate: 0.01 }),
                // Unsampled data is exact.
                sampled(3, 120, { confidence: null, sampleRate: 1 }),
              ],
            },
          ],
        }),
      ),
    );

    const result = await searchTraces.handler(
      z.object(searchTraces.inputSchema).parse({
        organizationSlug: "test-org",
        query: "transaction:checkout",
        period: "24h",
        timeSeries: { axes: [{ yAxis: "p95(span.duration)" }] },
      }),
      context,
    );

    const output = searchTracesOutputSchema.parse(result.structuredContent);
    const [series] = output.timeSeries?.series ?? [];
    expect(series?.lowConfidenceBucketCount).toBe(2);
    expect(series?.maximumBucket).toMatchObject({
      value: 900,
      lowConfidence: true,
    });
    expect(series?.buckets.map((b) => b.lowConfidence)).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(output.notes).toContainEqual(
      expect.stringContaining(
        "Axis 1 (p95(span.duration)): 2 of 4 buckets have low confidence",
      ),
    );
  });

  it("warns when every bucket has low confidence", async () => {
    mswServer.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          timeSeries: [
            {
              yAxis: "p95(span.duration)",
              meta: { interval: hour },
              values: [0, 1, 2].map((offset) => ({
                timestamp: timestamp + offset * hour,
                value: 100,
                incomplete: false,
                confidence: "low",
                sampleRate: 0.01,
              })),
            },
          ],
        }),
      ),
    );

    const result = await searchTraces.handler(
      z.object(searchTraces.inputSchema).parse({
        organizationSlug: "test-org",
        query: "transaction:checkout",
        period: "24h",
        timeSeries: { axes: [{ yAxis: "p95(span.duration)" }] },
      }),
      context,
    );

    const output = searchTracesOutputSchema.parse(result.structuredContent);
    expect(output.notes).toContainEqual(
      expect.stringContaining(
        "Axis 1 (p95(span.duration)): all 3 buckets have low confidence",
      ),
    );
  });

  it.each([
    {
      name: "incomplete buckets",
      ingestion: { status: "healthy", delaySeconds: 130.5 },
      note: "1 of 3 buckets are incomplete (see each bucket's `incompleteReason`).",
    },
    {
      name: "stalled ingestion",
      ingestion: { status: "stalled", completeThrough: timestamp + hour },
      note: `Sentry ingestion is stalled, and data is complete only through ${new Date(timestamp + hour).toISOString()}. 1 of 3 buckets are incomplete (see each bucket's \`incompleteReason\`).`,
    },
  ])("warns about $name", async ({ ingestion, note }) => {
    mswServer.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          timeSeries: [
            {
              yAxis: "count()",
              meta: { interval: hour },
              values: [
                // Outside retention is not late data, so it is not counted.
                {
                  timestamp,
                  value: 0,
                  incomplete: true,
                  incompleteReason: "OUTSIDE_RETENTION",
                },
                { timestamp: timestamp + hour, value: 9, incomplete: false },
                {
                  timestamp: timestamp + 2 * hour,
                  value: 0,
                  incomplete: true,
                  incompleteReason: "INGESTION_PENDING",
                },
              ],
            },
          ],
          meta: { ingestion },
        }),
      ),
    );

    const result = await searchTraces.handler(
      z.object(searchTraces.inputSchema).parse({
        organizationSlug: "test-org",
        query: "transaction:checkout",
        period: "24h",
        timeSeries: { axes: [{ yAxis: "count()" }] },
      }),
      context,
    );

    const output = searchTracesOutputSchema.parse(result.structuredContent);
    expect(output.notes).toContainEqual(expect.stringContaining(note));
  });

  it("sends search_traces crossEventQueries with the series", async () => {
    const requests: URLSearchParams[] = [];
    mswServer.use(
      http.get(endpoint, ({ request }) => {
        requests.push(new URL(request.url).searchParams);
        return HttpResponse.json({ timeSeries: [] });
      }),
    );

    await searchTraces.handler(
      z.object(searchTraces.inputSchema).parse({
        organizationSlug: "test-org",
        query: "span.op:http.server",
        period: "24h",
        timeSeries: { axes: [{ yAxis: "count()" }] },
        crossEventQueries: { logQuery: "severity:error" },
      }),
      context,
    );

    expect(requests[0]?.get("logQuery")).toBe("severity:error");
    expect(requests[0]?.get("query")).toBe("span.op:http.server");
  });

  it("caps returned buckets across axes and retains earlier maxima with a provider configured", async () => {
    vi.stubEnv("EMBEDDED_AGENT_PROVIDER", "openai");
    vi.stubEnv("OPENAI_API_KEY", "test-provider-key");
    const query = "timeout waiting for upstream";
    const axes = [
      { yAxis: "count()", transformations },
      { yAxis: "count_unique(message)", transformations },
    ];
    const values = Array.from({ length: 181 }, (_, index) => ({
      ...bucket,
      timestamp: timestamp + index * hour,
      value: index === 0 ? 100 : 1,
    }));
    mswServer.use(
      http.get(endpoint, ({ request }) => {
        expect(new URL(request.url).searchParams.get("query")).toBe(query);
        return HttpResponse.json({
          timeSeries: axes.map(({ yAxis }) => ({
            yAxis,
            meta: { interval: hour },
            values,
          })),
        });
      }),
    );
    const requestedEndpoints: string[] = [];
    const onRequest = ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      requestedEndpoints.push(`${url.origin}${url.pathname}`);
    };
    mswServer.events.on("request:start", onRequest);
    try {
      const args = {
        ...searchArgs("count()"),
        query,
        timeSeries: { interval: "1h", axes },
      };
      const result = await searchLogs.handler(
        z.object(searchLogs.inputSchema).parse(args),
        context,
      );
      expect(requestedEndpoints).toHaveLength(2);
      expect(requestedEndpoints).toEqual(
        expect.arrayContaining([endpoint, droppedEndpoint]),
      );
      const output = searchLogsOutputSchema.parse(result.structuredContent);
      const timeSeries = output.timeSeries;
      if (!timeSeries) throw new Error("Expected transformed series");
      expect(timeSeries.series).toHaveLength(2);
      for (const entry of timeSeries.series) {
        expect(entry.buckets).toHaveLength(180);
        expect(entry.buckets[0]?.time).toBe("2025-01-15T01:00:00.000Z");
        expect(entry.maximumBucket).toEqual({
          time: "2025-01-15T00:00:00.000Z",
          value: 100,
          derivedFromTransformedValues: true,
          lowConfidence: false,
        });
      }
      expect(output.notes).toEqual([
        expect.stringContaining("most recent 180 of 181 buckets"),
        expect.stringContaining("most recent 180 of 181 buckets"),
      ]);
    } finally {
      mswServer.events.removeListener("request:start", onRequest);
    }
  });

  it("returns an empty result when Sentry returns no series", async () => {
    mswServer.use(
      http.get(endpoint, () => HttpResponse.json({ timeSeries: [] })),
    );
    const result = await searchLogs.handler(
      z.object(searchLogs.inputSchema).parse(searchArgs("count()")),
      context,
    );
    expect(
      searchLogsOutputSchema.parse(result.structuredContent).timeSeries,
    ).toMatchObject({ series: [] });
  });

  it("preserves null buckets and transformation flags in JSON-safe output", async () => {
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
                },
                {
                  ...bucket,
                  timestamp: timestamp + 3_600_000,
                  value: 4,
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
    expect(result.structuredContent).toStrictEqual(
      JSON.parse(JSON.stringify(result.structuredContent)),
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
              filled: false,
              smoothed: false,
            },
            {
              value: 4,
              filled: false,
              smoothed: false,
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
        timeSeries: [emptyCountSeries, emptyCountSeries],
      }),
      message: /different number of series/,
    },
    {
      response: HttpResponse.json({
        timeSeries: [
          { ...emptyCountSeries, meta: { interval: hour, isOther: true } },
        ],
      }),
      message: /grouped or mismatched axes/,
    },
    {
      axes: [
        { yAxis: "count_unique(message)", transformations },
        { yAxis: "count()", transformations },
      ],
      response: HttpResponse.json({
        timeSeries: [
          emptyCountSeries,
          { ...emptyCountSeries, yAxis: "count_unique(message)" },
        ],
      }),
      message: /grouped or mismatched axes/,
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
    "reports a failed transformed search ($message)",
    async ({ axes, response, message }) => {
      const name = response.status === 400 ? "ApiValidationError" : "Error";
      mswServer.use(http.get(endpoint, () => response));
      const args = searchArgs("count()");
      args.timeSeries.axes = axes ?? [{ yAxis: "count()", transformations }];
      await expect(
        searchLogs.handler(
          z.object(searchLogs.inputSchema).parse(args),
          context,
        ),
      ).rejects.toMatchObject({
        name,
        message: expect.stringMatching(message),
      });
    },
  );
});
