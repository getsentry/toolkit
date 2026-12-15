import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mswServer, projectFixture } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { exploreSavedQueryDefinition } from "../../api-client/explore-saved-query";
import { buildServer } from "../../server";
import { getServerContext } from "../../test-setup";
import {
  collectionUrl,
  checkoutProjectUrl,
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
  const { projects, ...definition } = spanDefinition;
  const initial = { ...spanDefinition, queryPriority: "faster" };
  let stored = exploreSavedQueryDefinition.parse(initial);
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
      stored = exploreSavedQueryDefinition.parse(await request.json());
      return HttpResponse.json(savedQueryRecord(stored), { status: 201 });
    }),
    http.get(detailUrl, () => HttpResponse.json(savedQueryRecord(stored))),
    http.put(detailUrl, async ({ request }) => {
      const submitted = exploreSavedQueryDefinition.parse(await request.json());
      expect(submitted).not.toHaveProperty("queryPriority");
      stored = { ...submitted, queryPriority: stored.queryPriority };
      return HttpResponse.json(savedQueryRecord(stored));
    }),
    http.get(checkoutProjectUrl, () =>
      HttpResponse.json({ ...projectFixture, id: "123", slug: "checkout" }),
    ),
    http.get(
      `https://sentry.io/api/0/projects/${organizationSlug}/${projects[0]}/`,
      () => HttpResponse.json({ ...projectFixture, id: 123, slug: "checkout" }),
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
      arguments: {
        organizationSlug,
        definition: {
          ...definition,
          queryPriority: initial.queryPriority,
          projectFilter: { scope: "selected", projectSlugs: ["checkout"] },
        },
      },
    });
    expect(create.isError).toBeFalsy();
    expect(stored).toEqual(initial);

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
          "projectFilter": {
            "projectSlugs": [
              "checkout",
            ],
            "scope": "selected",
          },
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
          "queryPriority": "faster",
          "savedQueriesUrl": "https://test-org.sentry.io/explore/saved-queries/?query=name%3A%22Checkout+p95%22",
          "statsPeriod": "24h",
        },
      }
    `);
    expect(stored).toEqual({ ...initial, name: "Checkout p95" });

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
    expect(stored).toEqual({ ...initial, name: "Checkout p95", query });

    const get = await client.callTool({
      name: "get_explore_saved_query",
      arguments: { ...detailArgs, fresh: true },
    });
    const { savedQuery } = savedQueryOutputSchema.parse(get.structuredContent);
    expect(savedQuery.query).toEqual(query);
    expect(savedQuery.queryPriority).toBe("faster");
    expect(savedQuery.projectFilter).toEqual({
      scope: "selected",
      projectSlugs: ["checkout"],
    });
    if (savedQuery.projectFilter.scope !== "selected")
      throw new Error("Expected selected projects");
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
        projectSlug: savedQuery.projectFilter.projectSlugs[0],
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
    http.get(checkoutProjectUrl, () =>
      HttpResponse.json({ ...projectFixture, id: "123", slug: "checkout" }),
    ),
    http.put(detailUrl, write),
  );
  const params = z.object(tool.inputSchema).parse({
    ...detailArgs,
    changes: {
      projectFilter: { scope: "all" },
    },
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

it("rejects moving another project's query into the scoped project", async () => {
  const write = vi.fn(() => new HttpResponse(null, { status: 500 }));
  mswServer.use(
    http.get(detailUrl, () =>
      HttpResponse.json(
        savedQueryRecord({ ...spanDefinition, projects: [456] }),
      ),
    ),
    http.get(checkoutProjectUrl, () =>
      HttpResponse.json({ ...projectFixture, id: "123", slug: "checkout" }),
    ),
    http.put(detailUrl, write),
  );
  const params = z.object(tool.inputSchema).parse({
    ...detailArgs,
    changes: {
      projectFilter: { scope: "selected", projectSlugs: ["checkout"] },
    },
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

it("rejects an update with no changes before reading the query", async () => {
  const read = vi.fn(() => HttpResponse.json(savedQueryRecord(spanDefinition)));
  mswServer.use(http.get(detailUrl, read));
  const params = z
    .object(tool.inputSchema)
    .parse({ ...detailArgs, changes: {} });
  await expect(tool.handler(params, getServerContext())).rejects.toThrow(
    "Provide at least one field to update on the saved query.",
  );
  expect(read).not.toHaveBeenCalled();
});

it.each([
  { changes: { name: "Renamed" } },
  { changes: { start: "2026-12-01T00:00:00Z" } },
  { changes: { start: null, end: null } },
])(
  "requires a new range for an expired time range ($changes)",
  async ({ changes }) => {
    const write = vi.fn(() => new HttpResponse(null, { status: 500 }));
    const { statsPeriod: _, ...absolute } = spanDefinition;
    mswServer.use(
      http.get(detailUrl, () =>
        HttpResponse.json({
          ...savedQueryRecord({
            ...absolute,
            start: "2024-01-01T00:00:00.000000Z",
            end: "2024-01-02T00:00:00.000000Z",
          }),
          expired: true,
        }),
      ),
      http.put(detailUrl, write),
    );
    const params = z.object(tool.inputSchema).parse({ ...detailArgs, changes });
    await expect(tool.handler(params, getServerContext())).rejects.toThrow(
      "The saved time range has expired.",
    );
    expect(write).not.toHaveBeenCalled();
  },
);

it.each([
  { changes: { start: "2026-12-01T00:00:00Z" } },
  { changes: { end: "2026-12-02T00:00:00Z" } },
])(
  "rejects a start or end without the other ($changes)",
  async ({ changes }) => {
    const write = vi.fn(() => new HttpResponse(null, { status: 500 }));
    mswServer.use(
      http.get(detailUrl, () =>
        HttpResponse.json(savedQueryRecord(spanDefinition)),
      ),
      http.put(detailUrl, write),
    );
    const params = z.object(tool.inputSchema).parse({ ...detailArgs, changes });
    await expect(tool.handler(params, getServerContext())).rejects.toThrow(
      "Set start and end together, or clear both with null.",
    );
    expect(write).not.toHaveBeenCalled();
  },
);

it("keeps query keys and enum values it doesn't know when saving", async () => {
  let submitted: unknown;
  const query = [
    {
      mode: "aggregate",
      query: "",
      metric: { name: "latency", type: "exponential", unit: null },
      aggregateField: [{ yAxes: ["p50(value)"], stackMode: "percent" }],
      futureOption: true,
    },
  ];
  const stored = { ...spanDefinition, dataset: "metrics", query };
  mswServer.use(
    http.get(detailUrl, () => HttpResponse.json(savedQueryRecord(stored))),
    http.put(detailUrl, async ({ request }) => {
      submitted = await request.json();
      return HttpResponse.json({
        ...savedQueryRecord(stored),
        name: "Renamed",
      });
    }),
  );
  const params = z
    .object(tool.inputSchema)
    .parse({ ...detailArgs, changes: { name: "Renamed" } });
  const result = await tool.handler(params, getServerContext());
  expect(submitted).toMatchObject({ name: "Renamed", query });
  expect(result.structuredContent.savedQuery.query).toEqual(query);
});

it.each([
  {
    name: "an absolute range replaces the saved statsPeriod",
    saved: {},
    changes: { start: "2026-12-01T00:00:00Z", end: "2026-12-02T00:00:00Z" },
    expected: {
      statsPeriod: null,
      start: "2026-12-01T00:00:00Z",
      end: "2026-12-02T00:00:00Z",
    },
  },
  {
    name: "a statsPeriod replaces an expired absolute range",
    saved: {
      statsPeriod: undefined,
      start: "2024-01-01T00:00:00.000000Z",
      end: "2024-01-02T00:00:00.000000Z",
    },
    expired: true,
    changes: { statsPeriod: "7d" },
    expected: { statsPeriod: "7d", start: null, end: null },
  },
])("$name", async ({ saved, expired = false, changes, expected }) => {
  let submitted: unknown;
  const stored = { ...spanDefinition, ...saved };
  mswServer.use(
    http.get(detailUrl, () =>
      HttpResponse.json({ ...savedQueryRecord(stored), expired }),
    ),
    http.get(`https://sentry.io/api/0/projects/${organizationSlug}/123/`, () =>
      HttpResponse.json({ ...projectFixture, id: 123, slug: "checkout" }),
    ),
    http.put(detailUrl, async ({ request }) => {
      submitted = await request.json();
      return HttpResponse.json(savedQueryRecord(stored));
    }),
  );
  const params = z.object(tool.inputSchema).parse({ ...detailArgs, changes });
  await tool.handler(params, getServerContext());
  expect(submitted).toMatchObject(expected);
});

it("rejects a statsPeriod together with start and end", async () => {
  const write = vi.fn(() => new HttpResponse(null, { status: 500 }));
  mswServer.use(
    http.get(detailUrl, () =>
      HttpResponse.json(savedQueryRecord(spanDefinition)),
    ),
    http.put(detailUrl, write),
  );
  const params = z.object(tool.inputSchema).parse({
    ...detailArgs,
    changes: {
      statsPeriod: "7d",
      start: "2026-12-01T00:00:00Z",
      end: "2026-12-02T00:00:00Z",
    },
  });
  await expect(tool.handler(params, getServerContext())).rejects.toThrow(
    "Set either statsPeriod or start and end.",
  );
  expect(write).not.toHaveBeenCalled();
});

it("moves a segment_spans query to spans when saving", async () => {
  let submitted: unknown;
  const stored = { ...spanDefinition, dataset: "segment_spans" };
  mswServer.use(
    http.get(detailUrl, () => HttpResponse.json(savedQueryRecord(stored))),
    http.get(`https://sentry.io/api/0/projects/${organizationSlug}/123/`, () =>
      HttpResponse.json({ ...projectFixture, id: 123, slug: "checkout" }),
    ),
    http.put(detailUrl, async ({ request }) => {
      submitted = await request.json();
      return HttpResponse.json(savedQueryRecord(stored));
    }),
  );
  const params = z
    .object(tool.inputSchema)
    .parse({ ...detailArgs, changes: { name: "Renamed" } });
  await tool.handler(params, getServerContext());
  expect(submitted).toMatchObject({ dataset: "spans" });
});
