import { setAttributes, setTags } from "@sentry/core";
import { dashboardDetailsFixture, mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { createTestContext } from "../../test-utils/context";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import { executeToolHandler } from "../catalog-runtime/availability";
import { resolveDescription } from "../types";
import createDashboard, {
  createDashboardOutputSchema,
} from "./create-dashboard";

vi.mock("@sentry/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/core")>();
  return { ...actual, setTags: vi.fn(), setAttributes: vi.fn() };
});

const context = createTestContext();
const endpoint =
  "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/";

function create(
  params: Record<string, unknown>,
  toolContext: Parameters<typeof createDashboard.handler>[1] = context,
) {
  return executeToolHandler({
    tool: createDashboard,
    params: {
      organizationSlug: "sentry-mcp-evals",
      title: "Checkout",
      intent: "permanent",
      ...params,
    },
    context: toolContext,
  });
}

/** Echoes the posted dashboard back the way Sentry saves it. */
function useCreateHandler(
  respond?: (body: Record<string, unknown>) => Response,
) {
  const writes: Record<string, unknown>[] = [];
  mswServer.use(
    http.post(endpoint, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      writes.push(body);
      if (respond) return respond(body);
      const widgets = (body["widgets"] as Record<string, unknown>[]).map(
        (widget, index) => ({
          ...widget,
          id: String(500 + index),
          queries: (widget["queries"] as Record<string, unknown>[]).map(
            (query) => ({ ...query, id: String(600 + index) }),
          ),
        }),
      );
      return HttpResponse.json(
        {
          ...dashboardDetailsFixture,
          id: "400",
          title: body["title"],
          widgets,
          projects: body["projects"] ?? [],
          environment: body["environment"] ?? [],
          period: body["period"] ?? null,
          filters: {},
          isFavorited: false,
        },
        { status: 201 },
      );
    }),
  );
  return writes;
}

describe("create_dashboard", () => {
  it("points at the create API docs when get_doc is available", () => {
    const description = resolveDescription(createDashboard.description, {
      experimentalMode: false,
      availableToolNames: new Set(["create_dashboard", "get_doc"]),
      directToolNames: new Set(["create_dashboard", "get_doc"]),
    });
    expect(description).toContain(
      "Use the Sentry tool `get_doc` with path `/api/dashboards/create-a-new-dashboard-for-an-organization/`",
    );
  });

  it("omits the API docs pointer when get_doc is unavailable", () => {
    const description = resolveDescription(createDashboard.description, {
      experimentalMode: false,
      availableToolNames: new Set(["create_dashboard"]),
    });
    expect(description).not.toContain("get_doc");
  });

  it("creates an errors dashboard with widgets placed in rows", async () => {
    const writes = useCreateHandler();
    const result = await create({
      title: "Checkout errors",
      projectSlugs: ["cloudflare-mcp"],
      environments: ["production"],
      period: "7d",
      widgets: [
        {
          title: "Errors",
          displayType: "big_number",
          widgetType: "error-events",
          aggregates: ["count()"],
          query: "url:*checkout*",
        },
        {
          title: "Errors by page",
          displayType: "line",
          widgetType: "error-events",
          aggregates: ["count()"],
          groupBy: ["url"],
          query: "url:*checkout*",
        },
        {
          title: "Top errors",
          displayType: "table",
          widgetType: "error-events",
          aggregates: ["count()"],
          groupBy: ["title"],
          sort: "-count()",
        },
      ],
    });

    expect(writes).toMatchInlineSnapshot(`
      [
        {
          "environment": [
            "production",
          ],
          "period": "7d",
          "projects": [
            4509109104082945,
          ],
          "title": "Checkout errors",
          "widgets": [
            {
              "displayType": "big_number",
              "layout": {
                "h": 1,
                "minH": 1,
                "w": 2,
                "x": 0,
                "y": 0,
              },
              "queries": [
                {
                  "aggregates": [
                    "count()",
                  ],
                  "columns": [],
                  "conditions": "url:*checkout*",
                  "fields": [
                    "count()",
                  ],
                  "name": "",
                  "orderby": "",
                },
              ],
              "title": "Errors",
              "widgetType": "error-events",
            },
            {
              "displayType": "line",
              "layout": {
                "h": 2,
                "minH": 2,
                "w": 3,
                "x": 2,
                "y": 0,
              },
              "limit": 10,
              "queries": [
                {
                  "aggregates": [
                    "count()",
                  ],
                  "columns": [
                    "url",
                  ],
                  "conditions": "url:*checkout*",
                  "fields": [
                    "url",
                    "count()",
                  ],
                  "name": "",
                  "orderby": "-count()",
                },
              ],
              "title": "Errors by page",
              "widgetType": "error-events",
            },
            {
              "displayType": "table",
              "layout": {
                "h": 2,
                "minH": 2,
                "w": 6,
                "x": 0,
                "y": 2,
              },
              "queries": [
                {
                  "aggregates": [
                    "count()",
                  ],
                  "columns": [
                    "title",
                  ],
                  "conditions": "",
                  "fields": [
                    "title",
                    "count()",
                  ],
                  "name": "",
                  "orderby": "-count()",
                },
              ],
              "title": "Top errors",
              "widgetType": "error-events",
            },
          ],
        },
      ]
    `);
    assertStructuredOnlyResult(result);
    const content = getStructuredContent(result);
    expect(createDashboardOutputSchema.parse(content)).toEqual(content);
    expect(content).toMatchObject({
      dashboard: {
        id: "400",
        title: "Checkout errors",
        url: expect.stringContaining("/dashboard/400/"),
        widgets: [
          { id: "500", title: "Errors" },
          { id: "501", title: "Errors by page" },
          { id: "502", title: "Top errors" },
        ],
      },
    });
  });

  it("records the intent in telemetry and leaves it out of the request", async () => {
    const writes = useCreateHandler();
    await create({ intent: "ephemeral" });

    expect(setTags).toHaveBeenCalledWith({ "dashboard.intent": "ephemeral" });
    expect(setAttributes).toHaveBeenCalledWith({
      "dashboard.intent": "ephemeral",
    });
    expect(writes[0]).not.toHaveProperty("intent");
  });

  it("sends metric widgets grouped by attributes without looking the attributes up", async () => {
    const writes = useCreateHandler();
    await create({
      widgets: [
        {
          title: "Checkout duration by source",
          displayType: "line",
          widgetType: "tracemetrics",
          aggregates: [
            "count(value,checkout.duration,distribution,millisecond)",
            "avg(value,checkout.duration,distribution,millisecond)",
            "p95(value,checkout.duration,distribution,millisecond)",
          ],
          groupBy: ["market_source"],
        },
      ],
    });

    // The only request is the create: a new attribute needs no stored data.
    expect(writes).toHaveLength(1);
    expect(writes[0]?.["widgets"]).toMatchObject([
      {
        widgetType: "tracemetrics",
        // Sentry allows 10 series across the 3 aggregates.
        limit: 3,
        queries: [{ columns: ["market_source"] }],
      },
    ]);
  });

  it.each([
    [
      "a span aggregate on a metrics widget",
      {
        displayType: "line",
        widgetType: "tracemetrics",
        aggregates: ["p95(checkout.duration)"],
      },
      'Widget "Broken": "p95(checkout.duration)" is not a metric aggregate.',
    ],
    [
      "a percentile of a counter metric",
      {
        displayType: "line",
        widgetType: "tracemetrics",
        aggregates: ["p95(value,checkout.requests,counter,none)"],
      },
      'Widget "Broken": "p95(value,checkout.requests,counter,none)": counter metrics support only sum, per_second, per_minute.',
    ],
    [
      "an issue chart of an event aggregate",
      { displayType: "line", widgetType: "issue", aggregates: ["count()"] },
      'Widget "Broken": issue charts plot only count(new_issues) or count(resolved_issues), not "count()".',
    ],
    [
      "an issue table sorted by a field",
      {
        displayType: "table",
        widgetType: "issue",
        groupBy: ["issue", "title"],
        sort: "-count()",
      },
      'Widget "Broken": issue widgets sort only by date, new, trends, freq, or user',
    ],
    [
      "a query widget without a dataset",
      { displayType: "line", aggregates: ["count()"] },
      'Widget "Broken": widgetType is required.',
    ],
    [
      "a query widget without aggregates",
      { displayType: "line", widgetType: "spans" },
      'Widget "Broken": add at least one aggregate',
    ],
    [
      "a text widget with a query",
      { displayType: "text", widgetType: "spans", aggregates: ["count()"] },
      'Widget "Broken": text widgets have only a title',
    ],
    [
      "a chart shorter than Sentry allows",
      {
        displayType: "line",
        widgetType: "spans",
        aggregates: ["count()"],
        layout: { x: 0, y: 0, w: 3, h: 1 },
      },
      'Widget "Broken": layout.h must be at least 2',
    ],
  ])("rejects %s before writing", async (_name, widget, message) => {
    const writes = useCreateHandler();
    await expect(
      create({ widgets: [{ title: "Broken", ...widget }] }),
    ).rejects.toThrow(message);
    expect(writes).toEqual([]);
  });

  it("names the widget Sentry rejected", async () => {
    useCreateHandler(() =>
      HttpResponse.json(
        {
          widgets: [
            {},
            { queries: [{ fields: "Invalid fields: unknown function" }] },
          ],
        },
        { status: 400 },
      ),
    );
    await expect(
      create({
        widgets: [
          {
            title: "Fine",
            displayType: "big_number",
            widgetType: "spans",
            aggregates: ["count()"],
          },
          {
            title: "Typo",
            displayType: "big_number",
            widgetType: "spans",
            aggregates: ["cuont()"],
          },
        ],
      }),
    ).rejects.toThrow(
      'Widget "Typo": {"queries":[{"fields":"Invalid fields: unknown function"}]}',
    );
  });

  it("leaves the edit access hint off a rejected create", async () => {
    useCreateHandler(() =>
      HttpResponse.json(
        { detail: "You do not have permission to perform this action." },
        { status: 403 },
      ),
    );
    const error = await create({
      widgets: [
        {
          title: "Errors",
          displayType: "big_number",
          widgetType: "error-events",
          aggregates: ["count()"],
        },
      ],
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      "You do not have permission to perform this action.",
    );
    expect((error as Error).message).not.toContain("limits who can edit it");
  });

  it("creates the dashboard in the constrained project", async () => {
    const writes = useCreateHandler();
    await create(
      {},
      createTestContext({ constraints: { projectSlug: "cloudflare-mcp" } }),
    );
    expect(writes[0]?.["projects"]).toEqual([4509109104082945]);

    await expect(
      create(
        { projectSlugs: ["other-project"] },
        createTestContext({ constraints: { projectSlug: "cloudflare-mcp" } }),
      ),
    ).rejects.toThrow("outside the active project constraint");
  });
});
