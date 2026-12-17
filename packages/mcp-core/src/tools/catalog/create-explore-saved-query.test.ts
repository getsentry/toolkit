import { mswServer, projectFixture } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { getServerContext } from "../../test-setup";
import {
  collectionUrl,
  organizationSlug,
  savedQueryRecord,
  spanDefinition,
  checkoutProjectUrl,
} from "../../test-utils/explore-saved-query";
import tool from "./create-explore-saved-query";

it("defaults to the scoped project when Sentry returns a numeric ID", async () => {
  const { projects: _, ...definition } = spanDefinition;
  mswServer.use(
    http.get(checkoutProjectUrl, () =>
      HttpResponse.json({ ...projectFixture, id: 123, slug: "checkout" }),
    ),
    http.post(collectionUrl, async ({ request }) => {
      expect(await request.json()).toEqual(spanDefinition);
      return HttpResponse.json(savedQueryRecord(spanDefinition), {
        status: 201,
      });
    }),
  );
  const params = z
    .object(tool.inputSchema)
    .parse({ organizationSlug, definition });
  const result = await tool.handler(
    params,
    getServerContext({
      constraints: { organizationSlug, projectSlug: "checkout" },
    }),
  );
  expect(result.structuredContent.savedQuery.projectFilter).toEqual({
    scope: "selected",
    projectSlugs: ["checkout"],
  });
});

it("saves the metric identity and ordered visualization", async () => {
  const definition = {
    name: "Orders",
    dataset: "metrics",
    statsPeriod: "12h",
    interval: "30m",
    query: [
      {
        mode: "aggregate",
        query: "region:us",
        metric: { name: "orders", type: "counter", unit: null },
        aggregateField: [
          {
            yAxes: ["sum(value)"],
            transformations: ["fill(zero)", "smooth(sma,2)"],
          },
        ],
      },
    ],
  };
  const params = z.object(tool.inputSchema).parse({
    organizationSlug,
    definition: { ...definition, projectFilter: { scope: "all" } },
  });
  mswServer.use(
    http.post(collectionUrl, async ({ request }) => {
      const { projectFilter: _, ...savedDefinition } = params.definition;
      const stored = { ...savedDefinition, projects: [-1] };
      expect(await request.json()).toEqual(stored);
      return HttpResponse.json(savedQueryRecord(stored), {
        status: 201,
      });
    }),
  );
  const result = await tool.handler(params, getServerContext());
  expect(result.structuredContent).toMatchInlineSnapshot(`
    {
      "savedQuery": {
        "dataset": "metrics",
        "expired": false,
        "id": "42",
        "interval": "30m",
        "name": "Orders",
        "projectFilter": {
          "scope": "all",
        },
        "query": [
          {
            "aggregateField": [
              {
                "transformations": [
                  "fill(zero)",
                  "smooth(sma,2)",
                ],
                "yAxes": [
                  "sum(value)",
                ],
              },
            ],
            "metric": {
              "name": "orders",
              "type": "counter",
              "unit": null,
            },
            "mode": "aggregate",
            "query": "region:us",
          },
        ],
        "queryPriority": "normal",
        "savedQueriesUrl": "https://test-org.sentry.io/explore/saved-queries/?query=name%3A%22Orders%22",
        "statsPeriod": "12h",
      },
    }
  `);
});

it("rejects a start without an end before saving", async () => {
  const write = vi.fn(() => new HttpResponse(null, { status: 500 }));
  mswServer.use(http.post(collectionUrl, write));
  const { projects: _, statsPeriod: _period, ...definition } = spanDefinition;
  const params = z.object(tool.inputSchema).parse({
    organizationSlug,
    definition: { ...definition, start: "2026-12-01T00:00:00Z" },
  });
  await expect(tool.handler(params, getServerContext())).rejects.toThrow(
    "Set start and end together, or clear both with null.",
  );
  expect(write).not.toHaveBeenCalled();
});

it("rejects a statsPeriod together with start and end", async () => {
  const write = vi.fn(() => new HttpResponse(null, { status: 500 }));
  mswServer.use(http.post(collectionUrl, write));
  const { projects: _, ...definition } = spanDefinition;
  const params = z.object(tool.inputSchema).parse({
    organizationSlug,
    definition: {
      ...definition,
      start: "2026-12-01T00:00:00Z",
      end: "2026-12-02T00:00:00Z",
    },
  });
  await expect(tool.handler(params, getServerContext())).rejects.toThrow(
    "Set either statsPeriod or start and end.",
  );
  expect(write).not.toHaveBeenCalled();
});

it("doesn't create segment_spans queries", () => {
  const { projects: _, ...definition } = spanDefinition;
  const result = z.object(tool.inputSchema).safeParse({
    organizationSlug,
    definition: { ...definition, dataset: "segment_spans" },
  });
  expect(result.success).toBe(false);
});

it("rejects a project outside the scoped session before saving", async () => {
  const write = vi.fn(() => new HttpResponse(null, { status: 500 }));
  mswServer.use(
    http.get(checkoutProjectUrl, () =>
      HttpResponse.json({ ...projectFixture, id: "123", slug: "checkout" }),
    ),
    http.post(collectionUrl, write),
  );
  const { projects: _, ...definition } = spanDefinition;
  const params = z.object(tool.inputSchema).parse({
    organizationSlug,
    definition: { ...definition, projectFilter: { scope: "all" } },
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

it.each([
  { entry: { groupBy: "span.op", chartType: 1 }, success: true },
  { entry: { yAxes: ["count()"], groupBy: "span.op" }, success: false },
  { entry: { chartType: 1 }, success: false },
])(
  "accepts aggregate fields with exactly one of yAxes or groupBy ($entry)",
  ({ entry, success }) => {
    const { projects: _, ...definition } = spanDefinition;
    const result = z.object(tool.inputSchema).safeParse({
      organizationSlug,
      definition: {
        ...definition,
        query: [{ mode: "aggregate", aggregateField: [entry] }],
      },
    });
    expect(result.success).toBe(success);
  },
);
