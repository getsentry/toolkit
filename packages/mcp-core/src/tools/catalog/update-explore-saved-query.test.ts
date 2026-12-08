import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mswServer, projectFixture } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import type { ExploreSavedQueryDefinition } from "../../api-client/explore-saved-query";
import { buildServer } from "../../server";
import { getServerContext } from "../../test-setup";
import {
  collectionUrl,
  detailUrl,
  organizationSlug,
  savedQueryId,
  savedQueryRecord,
  spanDefinition,
} from "../../test-utils/explore-saved-query";
import { savedQueryOutputSchema } from "../support/explore-saved-queries";
import tool from "./update-explore-saved-query";

const detailArgs = { organizationSlug, savedQueryId };

it("saves, edits, reloads, and reruns the stored axes over MCP", async () => {
  let stored: unknown;
  const eventsUrl = `https://sentry.io/api/0/organizations/${organizationSlug}/events-timeseries/`;
  const search = vi.fn((query: URLSearchParams) =>
    HttpResponse.json({
      timeSeries: query.getAll("yAxis").map((yAxis) => ({
        yAxis,
        meta: { interval: 3_600_000 },
        values: [],
      })),
    }),
  );
  mswServer.use(
    http.post(collectionUrl, async ({ request }) => {
      stored = await request.json();
      return HttpResponse.json(
        { id: savedQueryId, expired: false, ...spanDefinition },
        { status: 201 },
      );
    }),
    http.get(detailUrl, () =>
      HttpResponse.json({
        id: savedQueryId,
        expired: false,
        ...z.record(z.string(), z.unknown()).parse(stored),
      }),
    ),
    http.put(detailUrl, async ({ request }) => {
      stored = await request.json();
      return HttpResponse.json({
        id: savedQueryId,
        expired: false,
        ...z.record(z.string(), z.unknown()).parse(stored),
      });
    }),
    http.get(
      `https://sentry.io/api/0/projects/${organizationSlug}/checkout/`,
      () =>
        HttpResponse.json({ ...projectFixture, id: "123", slug: "checkout" }),
    ),
    http.get(eventsUrl, ({ request }) =>
      search(new URL(request.url).searchParams),
    ),
  );
  const server = buildServer({
    context: getServerContext({
      grantedSkills: new Set(["inspect", "project-management"]),
    }),
  });
  const client = new Client({ name: "saved-query-workflow", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    await client.listTools();
    const create = await client.callTool({
      name: "create_explore_saved_query",
      arguments: { organizationSlug, definition: spanDefinition },
    });
    expect(create.isError).toBeFalsy();
    expect(stored).toEqual(spanDefinition);

    const rename = await client.callTool({
      name: "update_explore_saved_query",
      arguments: { ...detailArgs, changes: { name: "Checkout p95" } },
    });
    expect(rename.structuredContent).toMatchInlineSnapshot(`
      {
        "savedQuery": {
          "dataset": "spans",
          "environment": [
            "production",
          ],
          "expired": false,
          "id": "42",
          "interval": "1h",
          "name": "Checkout p95",
          "projects": [
            123,
          ],
          "query": [
            {
              "aggregateField": [
                {
                  "chartType": 0,
                  "transformations": [
                    "fill(locf)",
                    "smooth(sma,2)",
                  ],
                  "yAxes": [
                    "p95(span.duration)",
                  ],
                },
                {
                  "chartType": 0,
                  "transformations": [
                    "smooth(sma,3)",
                  ],
                  "yAxes": [
                    "p95(span.duration)",
                  ],
                },
              ],
              "mode": "aggregate",
              "query": "span.op:http.server",
            },
          ],
          "savedQueriesUrl": "https://test-org.sentry.io/explore/saved-queries/?query=Checkout+p95",
          "statsPeriod": "24h",
        },
      }
    `);
    expect(stored).toEqual({ ...spanDefinition, name: "Checkout p95" });

    const query = spanDefinition.query.map((entry) => ({
      ...entry,
      aggregateField: entry.aggregateField.map((chart, index) =>
        index === 0 ? { ...chart, transformations: [] } : chart,
      ),
    }));
    const clear = await client.callTool({
      name: "update_explore_saved_query",
      arguments: { ...detailArgs, changes: { query } },
    });
    expect(clear.isError).toBeFalsy();
    expect(stored).toEqual({ ...spanDefinition, name: "Checkout p95", query });

    const get = await client.callTool({
      name: "get_explore_saved_query",
      arguments: { ...detailArgs, fresh: true },
    });
    const { savedQuery } = savedQueryOutputSchema.parse(get.structuredContent);
    expect(savedQuery.query).toEqual(query);
    expect(savedQuery.projects).toEqual([123]);
    const restored = savedQuery.query[0];
    const axes = restored?.aggregateField?.flatMap((chart) =>
      chart.yAxes
        ? chart.yAxes.map((yAxis) => ({
            yAxis,
            transformations: chart.transformations,
          }))
        : [],
    );
    const rerun = await client.callTool({
      name: "search_traces",
      arguments: {
        organizationSlug,
        projectSlug: "checkout",
        query: `${restored?.query} environment:${savedQuery.environment?.[0]}`,
        period: savedQuery.statsPeriod,
        timeSeries: { axes, interval: savedQuery.interval },
      },
    });
    expect(rerun.isError).toBeFalsy();
    expect(search).toHaveBeenCalledOnce();
    const [request] = search.mock.calls[0] ?? [];
    expect(request?.get("project")).toBe("123");
    expect(request?.get("query")).toBe(
      "span.op:http.server environment:production",
    );
    expect(request?.get("statsPeriod")).toBe("24h");
    expect(request?.get("interval")).toBe("1h");
    expect(request?.getAll("yAxis")).toEqual([
      "p95(span.duration)",
      "p95(span.duration)",
    ]);
    expect(request?.getAll("transformations[0]")).toEqual([]);
    expect(request?.getAll("transformations[1]")).toEqual(["smooth(sma,3)"]);
  } finally {
    await client.close();
    await server.close();
  }
});

it.each([
  { status: 400, detail: "You do not have access to query transformations." },
  { status: 400, detail: "Interval could not be parsed" },
  { status: 403, detail: "You do not have permission to perform this action." },
])(
  "passes through Sentry's update rejection ($detail)",
  async ({ status, detail }) => {
    mswServer.use(
      http.get(detailUrl, () =>
        HttpResponse.json(savedQueryRecord(spanDefinition)),
      ),
      http.put(detailUrl, () => HttpResponse.json({ detail }, { status })),
    );
    const params = z
      .object(tool.inputSchema)
      .parse({ ...detailArgs, changes: { interval: "5m" } });
    await expect(
      tool.handler(params, getServerContext()),
    ).rejects.toMatchObject({ status, detail });
  },
);

it("rejects a project change outside the scoped session before writing", async () => {
  const write = vi.fn(() => new HttpResponse(null, { status: 500 }));
  mswServer.use(
    http.get(detailUrl, () =>
      HttpResponse.json(savedQueryRecord(spanDefinition)),
    ),
    http.get(
      `https://sentry.io/api/0/projects/${organizationSlug}/checkout/`,
      () =>
        HttpResponse.json({ ...projectFixture, id: "123", slug: "checkout" }),
    ),
    http.put(detailUrl, write),
  );
  const params = z.object(tool.inputSchema).parse({
    ...detailArgs,
    changes: {
      projects: [-1],
    } satisfies Partial<ExploreSavedQueryDefinition>,
  });
  await expect(
    tool.handler(
      params,
      getServerContext({
        constraints: { organizationSlug, projectSlug: "checkout" },
      }),
    ),
  ).rejects.toThrow("outside the active project constraint");
  expect(write).not.toHaveBeenCalled();
});
