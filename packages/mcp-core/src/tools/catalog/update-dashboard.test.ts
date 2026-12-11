import { dashboardDetailsFixture, mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { createTestContext } from "../../test-utils/context";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import { executeToolHandler } from "../catalog-runtime/availability";
import { resolveDescription } from "../types";
import updateDashboard, {
  updateDashboardOutputSchema,
} from "./update-dashboard";

const context = createTestContext();
const endpoint =
  "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/101/";

function update(params: Record<string, unknown>) {
  return executeToolHandler({
    tool: updateDashboard,
    params: {
      organizationSlug: "sentry-mcp-evals",
      dashboardIdOrTitle: "101",
      ...params,
    },
    context,
  });
}

function usePutHandler(respond?: () => Response) {
  const writes: Record<string, unknown>[] = [];
  mswServer.use(
    http.put(endpoint, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      writes.push(body);
      if (respond) return respond();
      return HttpResponse.json({
        ...dashboardDetailsFixture,
        title: body["title"],
      });
    }),
  );
  return writes;
}

describe("update_dashboard", () => {
  it("points at the edit API docs when get_doc is available", () => {
    const description = resolveDescription(updateDashboard.description, {
      experimentalMode: false,
      availableToolNames: new Set(["update_dashboard", "get_doc"]),
      directToolNames: new Set(["update_dashboard", "get_doc"]),
    });
    expect(description).toContain(
      "Use the Sentry tool `get_doc` with path `/api/dashboards/edit-an-organizations-custom-dashboard/`",
    );
  });

  it("omits the API docs pointer when get_doc is unavailable", () => {
    const description = resolveDescription(updateDashboard.description, {
      experimentalMode: false,
      availableToolNames: new Set(["update_dashboard"]),
    });
    expect(description).not.toContain("get_doc");
  });

  it("removes and adds widgets in one write, keeping the others as they are", async () => {
    const writes = usePutHandler();
    const result = await update({
      removeWidgetIds: ["202"],
      addWidgets: [
        {
          title: "Errors by page",
          displayType: "bar",
          widgetType: "error-events",
          aggregates: ["count()"],
          groupBy: ["url"],
        },
        {
          title: "Unhandled errors",
          displayType: "big_number",
          widgetType: "error-events",
          aggregates: ["count()"],
          query: "error.handled:false",
        },
      ],
    });

    expect(writes).toMatchInlineSnapshot(`
      [
        {
          "revisionSource": "edit-with-agent",
          "title": "Errors Overview",
          "widgets": [
            {
              "id": "201",
            },
            {
              "displayType": "bar",
              "layout": {
                "h": 2,
                "minH": 2,
                "w": 3,
                "x": 0,
                "y": 2,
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
                  "conditions": "",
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
              "displayType": "big_number",
              "layout": {
                "h": 1,
                "minH": 1,
                "w": 2,
                "x": 3,
                "y": 2,
              },
              "queries": [
                {
                  "aggregates": [
                    "count()",
                  ],
                  "columns": [],
                  "conditions": "error.handled:false",
                  "fields": [
                    "count()",
                  ],
                  "name": "",
                  "orderby": "",
                },
              ],
              "title": "Unhandled errors",
              "widgetType": "error-events",
            },
          ],
        },
      ]
    `);
    assertStructuredOnlyResult(result);
    const content = getStructuredContent(result);
    expect(updateDashboardOutputSchema.parse(content)).toEqual(content);
  });

  it("changes a widget's query in place, keeping its query ID", async () => {
    const writes = usePutHandler();
    await update({
      title: "Checkout",
      updateWidgets: [
        {
          widgetId: "201",
          aggregates: ["count()", "count_unique(user)"],
          groupBy: ["browser.name"],
        },
        { widgetId: "202", query: "is:unresolved level:error" },
      ],
    });

    expect(writes[0]).toMatchObject({ title: "Checkout" });
    // Sentry checks the limit against the display type in the request, so a
    // query edit names both, and a saved limit stays.
    expect(writes[0]?.["widgets"]).toEqual([
      {
        id: "201",
        displayType: "line",
        // 10 series across 2 aggregates.
        limit: 5,
        queries: [
          {
            id: "301",
            aggregates: ["count()", "count_unique(user)"],
            columns: ["browser.name"],
            // Saved fields keep their place, and new ones go at the end.
            fields: ["count()", "browser.name", "count_unique(user)"],
            conditions: "error.handled:true",
            // `-count` is the alias of `count()`, which is still selected.
            orderby: "-count",
          },
        ],
      },
      {
        id: "202",
        displayType: "table",
        limit: 5,
        queries: [
          {
            id: "302",
            aggregates: ["count()"],
            columns: ["issue"],
            fields: ["issue", "count()"],
            conditions: "is:unresolved level:error",
            orderby: "-count",
          },
        ],
      },
    ]);
  });

  it("resorts by the new first aggregate when a query edit removes the sorted one", async () => {
    const writes = usePutHandler();
    await update({
      updateWidgets: [{ widgetId: "202", aggregates: ["count_unique(user)"] }],
    });

    const widgets = writes[0]?.["widgets"] as Array<{
      queries?: Array<{ orderby?: string }>;
    }>;
    expect(widgets[1]?.queries?.[0]?.orderby).toBe("-count_unique(user)");
  });

  it("keeps a query's saved field order and aliases through a query edit", async () => {
    const writes = usePutHandler();
    const [widget] = dashboardDetailsFixture.widgets;
    const [query] = widget?.queries ?? [];
    mswServer.use(
      http.get(
        endpoint,
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [
              {
                ...widget,
                displayType: "table",
                queries: [
                  {
                    ...query,
                    name: "Checkout errors",
                    aggregates: ["count()", "count_unique(user)"],
                    columns: ["browser.name"],
                    fields: ["count()", "browser.name", "count_unique(user)"],
                    fieldAliases: ["Errors", "", "Users"],
                    orderby: "-count",
                  },
                ],
              },
            ],
          }),
        { once: true },
      ),
    );
    await update({
      updateWidgets: [
        {
          widgetId: "201",
          aggregates: ["count()", "p95(transaction.duration)"],
        },
      ],
    });

    const widgets = writes[0]?.["widgets"] as Array<{
      queries?: Array<Record<string, unknown>>;
    }>;
    const [written] = widgets[0]?.queries ?? [];
    // Leaving the name out keeps the saved legend name.
    expect(written).not.toHaveProperty("name");
    expect(written?.["fields"]).toEqual([
      "count()",
      "browser.name",
      "p95(transaction.duration)",
    ]);
    expect(written?.["fieldAliases"]).toEqual(["Errors", "", ""]);
  });

  it("clears saved aliases when an edit drops every aliased field", async () => {
    const writes = usePutHandler();
    const [widget] = dashboardDetailsFixture.widgets;
    const [query] = widget?.queries ?? [];
    mswServer.use(
      http.get(
        endpoint,
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [
              {
                ...widget,
                displayType: "table",
                queries: [
                  {
                    ...query,
                    aggregates: ["count()"],
                    columns: [],
                    fields: ["count()"],
                    fieldAliases: ["Errors"],
                  },
                ],
              },
            ],
          }),
        { once: true },
      ),
    );
    await update({
      updateWidgets: [{ widgetId: "201", aggregates: ["count_unique(user)"] }],
    });

    const widgets = writes[0]?.["widgets"] as Array<{
      queries?: Array<Record<string, unknown>>;
    }>;
    expect(widgets[0]?.queries?.[0]?.["fieldAliases"]).toEqual([""]);
  });

  it("edits a text widget that still reports a widget type", async () => {
    const writes = usePutHandler();
    const [widget] = dashboardDetailsFixture.widgets;
    mswServer.use(
      http.get(
        endpoint,
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [
              {
                ...widget,
                displayType: "text",
                widgetType: "error-events",
                queries: [],
              },
            ],
          }),
        { once: true },
      ),
    );
    await update({ updateWidgets: [{ widgetId: "201", title: "Notes" }] });

    expect(writes[0]?.["widgets"]).toEqual([{ id: "201", title: "Notes" }]);
  });

  it("keeps an issue widget's sort when a query edit changes its columns", async () => {
    const writes = usePutHandler();
    const [widget] = dashboardDetailsFixture.widgets;
    const [query] = widget?.queries ?? [];
    mswServer.use(
      http.get(
        endpoint,
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [
              {
                ...widget,
                displayType: "table",
                widgetType: "issue",
                queries: [
                  {
                    ...query,
                    aggregates: [],
                    columns: ["issue", "title"],
                    fields: ["issue", "title"],
                    orderby: "freq",
                  },
                ],
              },
            ],
          }),
        { once: true },
      ),
    );
    await update({
      updateWidgets: [{ widgetId: "201", groupBy: ["issue", "assignee"] }],
    });

    const widgets = writes[0]?.["widgets"] as Array<{
      queries?: Array<{ orderby?: string }>;
    }>;
    expect(widgets[0]?.queries?.[0]?.orderby).toBe("freq");
  });

  it("raises a widget that a new display type needs taller", async () => {
    const writes = usePutHandler();
    mswServer.use(
      http.get(
        endpoint,
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [
              {
                ...dashboardDetailsFixture.widgets[0],
                displayType: "big_number",
                layout: { x: 0, y: 0, w: 2, h: 1, minH: 1 },
              },
            ],
          }),
        { once: true },
      ),
    );
    await update({ updateWidgets: [{ widgetId: "201", displayType: "line" }] });

    expect(writes[0]?.["widgets"]).toEqual([
      {
        id: "201",
        displayType: "line",
        layout: { x: 0, y: 0, w: 2, h: 2, minH: 2 },
      },
    ]);
  });

  it("caps a saved table limit when the widget becomes a chart", async () => {
    const writes = usePutHandler();
    mswServer.use(
      http.get(
        endpoint,
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [{ ...dashboardDetailsFixture.widgets[1], limit: 20 }],
          }),
        { once: true },
      ),
    );
    await update({ updateWidgets: [{ widgetId: "202", displayType: "bar" }] });

    expect(writes[0]?.["widgets"]).toMatchObject([
      // Sentry allows tables 20 rows, and other charts 10 series.
      { id: "202", displayType: "bar", limit: 10 },
    ]);
  });

  it.each([
    [
      "a widget that is not on the dashboard",
      { removeWidgetIds: ["999"] },
      'Widget 999 is not on dashboard "Errors Overview".\n\nIts widgets:\n- Handled Errors (ID: 201)\n- Top Issues (ID: 202)',
    ],
    [
      "a widget named twice",
      {
        removeWidgetIds: ["201"],
        updateWidgets: [{ widgetId: "201", title: "Renamed" }],
      },
      "Widget 201 appears more than once",
    ],
    ["no change", {}, "Provide at least one change"],
  ])("rejects %s without writing", async (_name, params, message) => {
    const writes = usePutHandler();
    await expect(update(params)).rejects.toThrow(message);
    expect(writes).toEqual([]);
  });

  it("refuses to edit a prebuilt dashboard", async () => {
    const writes = usePutHandler();
    mswServer.use(
      http.get(
        endpoint,
        () => HttpResponse.json({ ...dashboardDetailsFixture, prebuiltId: 1 }),
        { once: true },
      ),
    );
    await expect(update({ title: "Mine" })).rejects.toThrow(
      "is a prebuilt Sentry dashboard and cannot be changed",
    );
    expect(writes).toEqual([]);
  });

  it("explains a dashboard that limits who can edit it", async () => {
    usePutHandler(() =>
      HttpResponse.json(
        { detail: "You do not have permission to perform this action." },
        { status: 403 },
      ),
    );
    await expect(update({ title: "Mine" })).rejects.toThrow(
      "This dashboard limits who can edit it.",
    );
  });
});
