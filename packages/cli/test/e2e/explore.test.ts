/** Explore time series through the real CLI router and HTTP transport. */

import { expect, test } from "vitest";
import { createE2EContext } from "../fixture.js";
import organizationFixture from "../fixtures/organization.json";
import projectFixture from "../fixtures/project.json";
import { useTestConfigDir, at } from "../helpers.js";
import { TEST_ORG, TEST_PROJECT, TEST_TOKEN } from "../mocks/routes.js";
import { createMockServer } from "../mocks/server.js";

const getConfigDir = useTestConfigDir("e2e-explore-");
const start = Date.UTC(2026, 0, 1);
const end = start + 240_000;

/** Minimal sanitized timeseries response with numeric, missing, and string values. */
const response = {
  meta: {
    dataset: "spans",
    start,
    end,
    ingestion: { status: "healthy", delaySeconds: 30 },
  },
  timeSeries: [
    {
      yAxis: "count()",
      meta: {
        valueType: "integer",
        valueUnit: null,
        interval: 120_000,
        dataScanned: "partial",
      },
      values: [
        { timestamp: start, value: 0, incomplete: false },
        {
          timestamp: start + 120_000,
          value: null,
          incomplete: true,
          incompleteReason: "INGESTION_PENDING",
          sampleRate: 0.5,
          confidence: "low",
        },
      ],
    },
    {
      yAxis: "latest_event()",
      meta: { valueType: "string", valueUnit: null, interval: 120_000 },
      values: [{ timestamp: start, value: "00123", incomplete: false }],
    },
  ],
};

/** The table of the same query. */
const table = {
  data: [{ "count()": 3, "latest_event()": "00123" }],
  meta: { fields: { "count()": "integer", "latest_event()": "string" } },
};

test("combines -b buckets with -t period and returns the table with the chart", async () => {
  const requests: URL[] = [];
  const server = createMockServer(
    [
      {
        method: "GET",
        path: `/api/0/organizations/${TEST_ORG}/`,
        response: organizationFixture,
      },
      {
        method: "GET",
        path: `/api/0/projects/${TEST_ORG}/${TEST_PROJECT}/`,
        response: projectFixture,
      },
      {
        method: "GET",
        path: `/api/0/organizations/${TEST_ORG}/events/`,
        response: table,
      },
      {
        method: "GET",
        path: `/api/0/organizations/${TEST_ORG}/events-timeseries/`,
        response: (request: Request) => {
          requests.push(new URL(request.url));
          return { body: response };
        },
      },
    ],
    { validTokens: [TEST_TOKEN] },
  );
  await server.start();
  try {
    const ctx = createE2EContext(getConfigDir(), server.url);
    await ctx.setAuthToken(TEST_TOKEN);
    const args = [
      "span",
      "explore",
      `${TEST_ORG}/${TEST_PROJECT}`,
      "-b",
      "2m",
      "-F",
      "count()",
      "-F",
      "latest_event()",
      "-t",
      "2026-01-01T00:00:00Z..2026-01-01T00:04:00Z",
      "--environment",
      "production,canary",
      "--query",
      "span.op:http.server OR span.status:internal_error",
      "--json",
    ];
    const result = await ctx.run(args);

    expect(result.exitCode, result.stderr + result.stdout).toBe(0);
    expect(requests).toHaveLength(1);
    const params = at(requests, 0).searchParams;
    expect(params.getAll("yAxis")).toEqual(["count()", "latest_event()"]);
    expect(Object.fromEntries(params)).toEqual({
      dataset: "spans",
      yAxis: "latest_event()",
      interval: "2m",
      project: projectFixture.id,
      query:
        "environment:[production,canary] (span.op:http.server OR span.status:internal_error)",
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
    });
    const output = JSON.parse(result.stdout);
    expect(output.timeSeries).toEqual({ ...response, dataset: "spans" });
    expect(output.table).toMatchObject({ ...table, dataset: "spans" });

    // --fields picks the table's columns; the chart keeps its buckets whole.
    const projected = await ctx.run([...args, "--fields", "count()"]);

    expect(projected.exitCode, projected.stderr + projected.stdout).toBe(0);
    const projectedOutput = JSON.parse(projected.stdout);
    expect(projectedOutput.table.data).toEqual([{ "count()": 3 }]);
    expect(projectedOutput.timeSeries).toEqual({
      ...response,
      dataset: "spans",
    });
  } finally {
    server.stop();
  }
});
