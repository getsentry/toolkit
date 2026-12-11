import {
  dashboardDetailsFixture,
  dashboardListFixture,
  mswServer,
} from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import getDashboardDetails, {
  getDashboardDetailsOutputSchema,
} from "./get-dashboard-details.js";

function getDashboard(result: unknown) {
  assertStructuredOnlyResult(result);
  const content = getStructuredContent(result);
  const parsed = getDashboardDetailsOutputSchema.parse(content);
  expect(parsed).toEqual(content);
  return parsed.dashboard;
}

const context = {
  constraints: {
    organizationSlug: null,
  },
  accessToken: "access-token",
  userId: "1",
};

const projectConstrainedContext = {
  ...context,
  constraints: {
    ...context.constraints,
    projectSlug: "cloudflare-mcp",
  },
};

const DROPPED_EVENTS_URL =
  "https://sentry.io/api/0/organizations/sentry-mcp-evals/events-dropped/";

function droppedEventsResponse({
  dropped,
  accepted,
}: {
  dropped: number;
  accepted: number;
}) {
  const bucket = { type: "system", category: "error", start: 0, end: 0 };
  return {
    meta: { dataset: "errors", start: 0, end: 0, interval: 3_600_000 },
    droppedEvents: [
      {
        ...bucket,
        outcome: "rate_limited",
        reason: "key_quota",
        count: dropped,
        tags: ["unintentional"],
      },
    ],
    acceptedEvents: [
      {
        ...bucket,
        outcome: "accepted",
        reason: "accepted",
        count: accepted,
        tags: [],
      },
    ],
  };
}

describe("get_dashboard_details", () => {
  beforeEach(() => {
    mswServer.use(
      http.get(DROPPED_EVENTS_URL, () =>
        HttpResponse.json(droppedEventsResponse({ dropped: 0, accepted: 0 })),
      ),
    );
  });
  afterEach(() => mswServer.resetHandlers());

  it("returns dashboard details by ID", async () => {
    mswServer.use(
      http.get(DROPPED_EVENTS_URL, () =>
        HttpResponse.json(
          droppedEventsResponse({ dropped: 400, accepted: 1000 }),
        ),
      ),
    );

    const result = await getDashboardDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        dashboardIdOrTitle: "101",
      },
      context,
    );

    assertStructuredOnlyResult(result);
    const content = getStructuredContent(result);
    expect(getDashboardDetailsOutputSchema.parse(content)).toEqual(content);
    expect(content).toMatchInlineSnapshot(`
      {
        "dashboard": {
          "createdBy": "Jane Developer",
          "createdByEmail": "jane@example.com",
          "dateCreated": "2025-04-14T10:15:00.000Z",
          "end": null,
          "environments": [
            "production",
          ],
          "expired": false,
          "filters": {
            "globalFilters": [
              {
                "dataset": "error-events",
                "tagKey": "browser.name",
                "value": "browser.name:[Chrome]",
              },
            ],
            "releaseIds": [
              "1234",
            ],
            "releases": [
              "frontend@1.2.3",
            ],
          },
          "id": "101",
          "isFavorited": true,
          "period": "24h",
          "prebuiltId": null,
          "projects": [
            "4509106749636608",
          ],
          "start": null,
          "title": "Errors Overview",
          "url": "https://sentry-mcp-evals.sentry.io/dashboard/101/?project=4509106749636608&statsPeriod=24h",
          "utc": true,
          "widgets": [
            {
              "datasetSource": "discover",
              "description": "Handled errors over time",
              "displayType": "line",
              "id": "201",
              "interval": "5m",
              "layout": {
                "h": 2,
                "w": 6,
                "x": 0,
                "y": 0,
              },
              "limit": null,
              "queries": [
                {
                  "aggregates": [
                    "count()",
                  ],
                  "columns": [],
                  "conditions": "error.handled:true",
                  "fields": [
                    "count()",
                  ],
                  "name": null,
                  "orderby": "-count",
                },
              ],
              "title": "Handled Errors",
              "widgetType": "error-events",
            },
            {
              "datasetSource": "discover",
              "description": null,
              "displayType": "table",
              "id": "202",
              "interval": "5m",
              "layout": {
                "h": 3,
                "w": 6,
                "x": 0,
                "y": 2,
              },
              "limit": 5,
              "queries": [
                {
                  "aggregates": [
                    "count()",
                  ],
                  "columns": [
                    "issue",
                  ],
                  "conditions": "is:unresolved",
                  "fields": [
                    "issue",
                    "count()",
                  ],
                  "name": "Top Issues",
                  "orderby": "-count",
                },
              ],
              "title": "Top Issues",
              "widgetType": "error-events",
            },
          ],
        },
        "droppedData": [
          {
            "dataset": "errors",
            "dominantReasons": [
              "key_quota",
            ],
            "share": 0.2857142857142857,
            "totalDropped": 400,
          },
        ],
      }
    `);
    const text = JSON.stringify(content);
    // Backend-only fields stay out of the mapped payload.
    for (const leaked of ["permissions", "teamsWithEditAccess"]) {
      expect(text).not.toContain(leaked);
    }
  });

  it("resolves an exact dashboard title", async () => {
    const result = await getDashboardDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        dashboardIdOrTitle: "errors overview",
      },
      context,
    );

    expect(getDashboard(result)).toMatchObject({
      id: "101",
      title: "Errors Overview",
    });
  });

  it("resolves dashboard titles after applying the active project constraint", async () => {
    let requestUrl: string | undefined;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/",
        ({ request }) => {
          requestUrl = request.url;
          return HttpResponse.json([
            {
              ...dashboardListFixture[0],
              title: "Shared Dashboard",
            },
            {
              ...dashboardListFixture[1],
              title: "Shared Dashboard",
            },
          ]);
        },
      ),
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/102/",
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            id: "102",
            title: "Shared Dashboard",
            projects: [],
            widgets: [],
          }),
      ),
    );

    const result = await getDashboardDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        dashboardIdOrTitle: "Shared Dashboard",
      },
      projectConstrainedContext,
    );

    if (!requestUrl) {
      throw new Error("Expected dashboard list request to be captured.");
    }
    expect(new URL(requestUrl).searchParams.has("project")).toBe(false);
    expect(getDashboard(result)).toMatchObject({
      id: "102",
      url: "https://sentry-mcp-evals.sentry.io/dashboard/102/?project=4509109104082945&statsPeriod=24h",
    });
  });

  it("returns prebuilt dashboards whose widgets were never persisted", async () => {
    const [listedDashboard] = dashboardListFixture;
    assert(listedDashboard, "Expected a fixture dashboard");
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/",
        () =>
          HttpResponse.json([
            {
              ...listedDashboard,
              id: "default-overview",
              title: "General",
              projects: [],
            },
          ]),
      ),
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/default-overview/",
        () =>
          HttpResponse.json({
            id: "default-overview",
            title: "General",
            dateCreated: "",
            createdBy: "",
            widgets: [
              {
                title: "Number of Errors",
                displayType: "big_number",
                interval: "5m",
                widgetType: "discover",
                queries: [
                  {
                    name: "",
                    conditions: "!event.type:transaction",
                    fields: ["count()"],
                    aggregates: ["count()"],
                    columns: [],
                    orderby: "",
                  },
                ],
              },
            ],
          }),
      ),
    );

    const dashboard = getDashboard(
      await getDashboardDetails.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          dashboardIdOrTitle: "General",
        },
        context,
      ),
    );

    expect(dashboard.id).toBe("default-overview");
    expect(dashboard.dateCreated).toBeNull();
    expect(dashboard.widgets).toHaveLength(1);
    expect(dashboard.widgets[0]).toMatchObject({
      id: "unknown",
      title: "Number of Errors",
      queries: [
        { aggregates: ["count()"], conditions: "!event.type:transaction" },
      ],
    });
  });

  it("returns a null creator when Sentry has no usable identity", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/101/",
        () => HttpResponse.json({ ...dashboardDetailsFixture, createdBy: {} }),
      ),
    );

    const dashboard = getDashboard(
      await getDashboardDetails.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          dashboardIdOrTitle: "101",
        },
        context,
      ),
    );

    expect(dashboard.createdBy).toBeNull();
    expect(dashboard.createdByEmail).toBeNull();
  });

  it("returns candidates for ambiguous dashboard titles", async () => {
    const [firstDashboard, secondDashboard] = dashboardListFixture;
    assert(
      firstDashboard && secondDashboard,
      "Expected two fixture dashboards",
    );
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/",
        () =>
          HttpResponse.json([
            firstDashboard,
            {
              ...secondDashboard,
              title: firstDashboard.title,
            },
          ]),
      ),
    );

    await expect(
      getDashboardDetails.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          dashboardIdOrTitle: firstDashboard.title,
        },
        context,
      ),
    ).rejects.toThrow(
      'Multiple dashboards match the title "Errors Overview". Use a dashboard ID instead.',
    );
  });

  it("rejects missing dashboard titles", async () => {
    await expect(
      getDashboardDetails.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          dashboardIdOrTitle: "Missing Dashboard",
        },
        context,
      ),
    ).rejects.toThrow(
      'No dashboard with title "Missing Dashboard" found in "sentry-mcp-evals".',
    );
  });

  it("rejects dashboards outside the active project constraint", async () => {
    const paths: string[] = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/",
        ({ request }) => {
          paths.push(new URL(request.url).pathname);
          return HttpResponse.json({
            id: "4509109104082945",
            slug: "cloudflare-mcp",
            name: "cloudflare-mcp",
          });
        },
      ),
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/101/",
        ({ request }) => {
          paths.push(new URL(request.url).pathname);
          return HttpResponse.json(dashboardDetailsFixture);
        },
      ),
    );

    await expect(
      getDashboardDetails.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          dashboardIdOrTitle: "101",
        },
        projectConstrainedContext,
      ),
    ).rejects.toThrow(/Dashboard/);
    expect(paths).toEqual([
      "/api/0/projects/sentry-mcp-evals/cloudflare-mcp/",
      "/api/0/organizations/sentry-mcp-evals/dashboards/101/",
    ]);
  });

  it("accepts dashboard payloads with no widgets", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/101/",
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [],
          }),
      ),
    );

    const result = await getDashboardDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        dashboardIdOrTitle: "101",
      },
      context,
    );

    expect(getDashboard(result).widgets).toEqual([]);
  });

  function mockQuery(query: Record<string, unknown>) {
    const [widget] = dashboardDetailsFixture.widgets;
    assert(widget, "Expected a fixture widget");
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/101/",
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [
              {
                ...widget,
                widgetType: "spans",
                queries: [{ ...widget.queries[0], ...query }],
              },
            ],
          }),
      ),
    );
  }

  async function getFirstQuery() {
    const dashboard = getDashboard(
      await getDashboardDetails.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          dashboardIdOrTitle: "101",
        },
        context,
      ),
    );
    const [widget] = dashboard.widgets;
    assert(widget, "Expected a widget");
    const [query] = widget.queries;
    assert(query, "Expected a widget query");
    return query;
  }

  it("describes saved transformations by aggregate position", async () => {
    mockQuery({
      fields: ["count()", "count()", "p95(span.duration)"],
      aggregates: ["count()", "count()", "p95(span.duration)"],
      transformations: {
        "2": [],
        "1": ["smooth(asap,7)", "fill(zero)"],
        "0": ["fill( linear )", "smooth( ema , 7 , 0.25 )"],
      },
    });

    expect((await getFirstQuery()).transformations).toMatchInlineSnapshot(`
      [
        {
          "aggregate": "count()",
          "aggregateIndex": 0,
          "description": "count() (aggregate 1): fill( linear ) → smooth( ema , 7 , 0.25 )",
          "transformations": [
            "fill( linear )",
            "smooth( ema , 7 , 0.25 )",
          ],
        },
        {
          "aggregate": "count()",
          "aggregateIndex": 1,
          "description": "count() (aggregate 2): smooth(asap,7) → fill(zero)",
          "transformations": [
            "smooth(asap,7)",
            "fill(zero)",
          ],
        },
        {
          "aggregate": "p95(span.duration)",
          "aggregateIndex": 2,
          "description": "p95(span.duration) (aggregate 3): none",
          "transformations": [],
        },
      ]
    `);
  });

  it("keeps saved positions that no longer match an aggregate", async () => {
    mockQuery({
      aggregates: ["count()"],
      transformations: { "3": ["fill(linear)"] },
    });

    expect((await getFirstQuery()).transformations).toEqual([
      {
        aggregateIndex: 3,
        aggregate: null,
        transformations: ["fill(linear)"],
        description: "aggregate 4 (no aggregate): fill(linear)",
      },
    ]);
  });

  it("omits transformations when none are saved", async () => {
    mockQuery({ transformations: {} });

    expect(await getFirstQuery()).not.toHaveProperty("transformations");
  });

  it("returns null transformations when the server does not report them", async () => {
    const { transformations: _, ...query } =
      dashboardDetailsFixture.widgets[0]!.queries[0]!;
    const [widget] = dashboardDetailsFixture.widgets;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/101/",
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [{ ...widget, queries: [query] }],
          }),
      ),
    );

    expect((await getFirstQuery()).transformations).toBeNull();
  });

  it("accepts widgets whose display type is null", async () => {
    const [widget] = dashboardDetailsFixture.widgets;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/dashboards/101/",
        () =>
          HttpResponse.json({
            ...dashboardDetailsFixture,
            widgets: [{ ...widget, displayType: null }],
          }),
      ),
    );

    const result = await getDashboardDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        dashboardIdOrTitle: "101",
      },
      context,
    );

    expect(getDashboard(result).widgets[0]).toMatchObject({
      title: "Handled Errors",
      displayType: null,
    });
  });

  it("scopes dropped data to the dashboard's projects, environments, and period", async () => {
    let params = new URLSearchParams();
    mswServer.use(
      http.get(DROPPED_EVENTS_URL, ({ request }) => {
        params = new URL(request.url).searchParams;
        return HttpResponse.json(
          droppedEventsResponse({ dropped: 0, accepted: 0 }),
        );
      }),
    );

    await getDashboardDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        dashboardIdOrTitle: "101",
      },
      context,
    );

    expect({
      dataset: params.get("dataset"),
      project: params.getAll("project"),
      environment: params.getAll("environment"),
      statsPeriod: params.get("statsPeriod"),
    }).toEqual({
      dataset: "errors",
      project: ["4509106749636608"],
      environment: ["production"],
      statsPeriod: "24h",
    });
  });

  it("omits dropped data below 5% of the dashboard's events", async () => {
    mswServer.use(
      http.get(DROPPED_EVENTS_URL, () =>
        HttpResponse.json(
          droppedEventsResponse({ dropped: 10, accepted: 1000 }),
        ),
      ),
    );

    const result = await getDashboardDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        dashboardIdOrTitle: "101",
      },
      context,
    );

    assertStructuredOnlyResult(result);
    expect(getStructuredContent(result)).not.toHaveProperty("droppedData");
  });
});
