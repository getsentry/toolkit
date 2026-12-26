import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { buildServer } from "./server";
import { MAX_SERVER_INSTRUCTIONS_LENGTH } from "./server-instructions";
import type { Access } from "./access";
import { getStructuredContent } from "./test-utils/structured-content";
import tools from "./tools/index";
import { EXPOSE_ALL_TOOLS } from "./tools/exposure";
import { isToolVisibleInMode } from "./tools/types";
import type { ServerContext } from "./types";
import { LIB_VERSION } from "./version";

vi.mock("@sentry/core/server", () => ({
  wrapMcpServerWithSentry: vi.fn((server) => server),
}));

const ALL_ACCESS = new Set<Access>([
  "inspect",
  "triage",
  "project-management",
  "seer",
]);

function getContext(overrides: Partial<ServerContext> = {}): ServerContext {
  return {
    accessToken: "test-token",
    grantedAccess: ALL_ACCESS,
    constraints: { organizationSlug: null, projectSlug: null },
    sentryHost: "sentry.io",
    ...overrides,
  };
}

async function withClient<T>(
  context: ServerContext,
  run: (client: Client) => Promise<T>,
  experimentalMode = false,
): Promise<T> {
  const server = buildServer({ context, experimentalMode });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "all-tools-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

async function listToolNames(context: ServerContext): Promise<string[]> {
  return await withClient(context, async (client) =>
    (await client.listTools()).tools.map((tool) => tool.name).sort(),
  );
}

/**
 * Paths of `type: "array"` nodes whose `items` is not a schema object.
 *
 * VS Code Copilot rejects a tool at registration when any array lacks a
 * truthy `items`, and GPT models need an item type. `z.tuple` emits
 * `prefixItems` with `items: false`, which trips this.
 */
function findArraysWithoutItemSchema(
  schema: unknown,
  path: string[] = [],
): string[] {
  if (!schema || typeof schema !== "object") {
    return [];
  }
  if (Array.isArray(schema)) {
    return schema.flatMap((item, index) =>
      findArraysWithoutItemSchema(item, [...path, String(index)]),
    );
  }

  const record = schema as Record<string, unknown>;
  const types = Array.isArray(record["type"])
    ? record["type"]
    : [record["type"]];
  const items = record["items"];
  const violations =
    types.includes("array") &&
    (!items || typeof items !== "object" || Array.isArray(items))
      ? [path.join(".") || "(root)"]
      : [];

  return [
    ...violations,
    ...Object.entries(record).flatMap(([key, value]) =>
      findArraysWithoutItemSchema(value, [...path, key]),
    ),
  ];
}

/** Paths of nodes that list `additionalProperties: false`. */
function findClosedObjects(schema: unknown, path: string[] = []): string[] {
  if (!schema || typeof schema !== "object") {
    return [];
  }
  const entries = Object.entries(schema);
  const closed =
    !Array.isArray(schema) &&
    (schema as Record<string, unknown>)["additionalProperties"] === false
      ? [path.join(".") || "(root)"]
      : [];
  return [
    ...closed,
    ...entries.flatMap(([key, value]) =>
      findClosedObjects(value, [...path, key]),
    ),
  ];
}

// server.test.ts covers the gateway surface used when the flag is off.
describe.skipIf(!EXPOSE_ALL_TOOLS)("buildServer with EXPOSE_ALL_TOOLS", () => {
  it("lists every access-granted tool and drops the catalog gateway", async () => {
    const toolNames = await listToolNames(getContext());

    const expected = Object.values(tools)
      .filter(
        (tool) =>
          isToolVisibleInMode(tool, false) &&
          tool.access.some((access) => ALL_ACCESS.has(access)) &&
          tool.name !== "search_sentry_tools" &&
          tool.name !== "execute_sentry_tool" &&
          !tool.deprecated &&
          // Hidden without a telemetry DSN, which tests do not configure.
          tool.name !== "submit_feedback_to_sentry_team",
      )
      .map((tool) => tool.name)
      .sort();

    expect(toolNames).toEqual(expected);
    expect(toolNames).toContain("whoami");
    expect(toolNames).toContain("get_issue_details");
    expect(toolNames).toContain("create_project");
  });

  describe("personal Inbox", () => {
    const org = "sentry-mcp-evals";
    const url = `https://sentry.io/api/0/organizations/${org}/inbox/`;
    const context = getContext({ constraints: { organizationSlug: org } });

    it.each([
      [false, "triage", []],
      [false, "inspect", []],
      [true, "triage", ["find_inbox_items", "update_inbox_items"]],
      [true, "inspect", ["find_inbox_items"]],
    ] as const)(
      "lists the tools for experimental=%s and access=%s",
      async (experimental, access, expected) => {
        await withClient(
          { ...context, grantedAccess: new Set([access]) },
          async (client) => {
            const { tools } = await client.listTools();
            expect(
              tools
                .map((t) => t.name)
                .filter((name) => name.includes("inbox"))
                .sort(),
            ).toEqual(expected);
          },
          experimental,
        );
      },
    );

    it.each(["find_inbox_items", "update_inbox_items"])(
      "hides %s in project-scoped sessions",
      async (name) => {
        await withClient(
          getContext({
            constraints: { organizationSlug: org, projectSlug: "frontend" },
          }),
          async (client) => {
            const { tools } = await client.listTools();
            expect(tools.map((tool) => tool.name)).not.toContain(name);
            await expect(
              client.callTool({ name, arguments: {} }),
            ).rejects.toThrow(`Tool ${name} not found`);
          },
          true,
        );
      },
    );

    it.each([
      ["archive", "102", true],
      ["unarchive", "104", false],
    ] as const)(
      "%s changes only the selected item's archive state",
      async (action, itemId, isArchived) => {
        mswServer.use(
          http.put(url, async ({ request }) => {
            expect(new URL(request.url).searchParams.getAll("id")).toEqual([
              itemId,
            ]);
            expect(await request.json()).toEqual({ isArchived });
            return HttpResponse.json({ updatedCount: 1 });
          }),
        );
        const result = await withClient(
          context,
          (client) =>
            client.callTool({
              name: "update_inbox_items",
              arguments: { action, itemIds: [itemId] },
            }),
          true,
        );
        expect(result.structuredContent).toEqual({
          action,
          selection: [itemId],
          matchedCount: 1,
        });
      },
    );
  });

  it("exports each tool's title in tools/list", async () => {
    const listed = await withClient(
      getContext(),
      async (client) => (await client.listTools()).tools,
    );
    const titles = new Map(
      Object.values(tools).map((tool) => [tool.name, tool.title]),
    );

    expect(listed.length).toBeGreaterThan(0);
    for (const tool of listed) {
      expect(tool.title, tool.name).toBe(titles.get(tool.name));
      expect(tool.title?.trim(), tool.name).toBeTruthy();
    }
  });

  it.each([false, true])(
    "gives every array in tools/list an item schema (experimentalMode=%s)",
    async (experimentalMode) => {
      const listed = await withClient(
        getContext(),
        async (client) => (await client.listTools()).tools,
        experimentalMode,
      );

      expect(listed.length).toBeGreaterThan(0);
      const violations = listed.flatMap((tool) =>
        findArraysWithoutItemSchema(tool.inputSchema).map(
          (path) => `${tool.name}: ${path}`,
        ),
      );
      expect(violations).toEqual([]);
    },
  );

  // A client validates results against the tools/list it cached, so a closed
  // object breaks it as soon as a later deploy adds a field (#2293).
  it.each([false, true])(
    "lists output schemas with open objects (experimentalMode=%s)",
    async (experimentalMode) => {
      const listed = await withClient(
        getContext(),
        async (client) => (await client.listTools()).tools,
        experimentalMode,
      );

      expect(listed.some((tool) => tool.outputSchema)).toBe(true);
      const violations = listed.flatMap((tool) =>
        findClosedObjects(tool.outputSchema).map(
          (path) => `${tool.name}: ${path}`,
        ),
      );
      expect(violations).toEqual([]);
    },
  );

  it("lists the replacements of deprecated tools instead of the tools", async () => {
    const toolNames = await listToolNames(getContext());
    const deprecatedTools = Object.values(tools).filter(
      (tool) => tool.deprecated,
    );

    expect(deprecatedTools.map((tool) => tool.name).sort()).toEqual([
      "get_ai_conversation_details",
      "search_ai_conversations",
      "search_events",
    ]);
    for (const tool of deprecatedTools) {
      expect(toolNames).not.toContain(tool.name);
      for (const replacement of tool.deprecated?.replacedBy ?? []) {
        expect(toolNames).toContain(replacement);
      }
    }
  });

  it("returns server instructions that fit the harness cap", async () => {
    const instructions = await withClient(getContext(), async (client) =>
      client.getInstructions(),
    );

    expect(instructions?.length).toBeLessThanOrEqual(
      MAX_SERVER_INSTRUCTIONS_LENGTH,
    );
    expect(instructions).toMatchInlineSnapshot(`
      "Use Sentry tools for the user's production apps (errors, crashes, issues, traces, slow requests, logs, metrics, replays, profiles, releases, monitors, alerts), their Sentry account, and adding Sentry or error monitoring to an app.
      - User is new, unsure what to do, or getting empty results: call find_projects. No projects: offer to set up their app. Has projects: offer to review top issues with search_issues.
      - App setup: reuse the app's project (find_dsns) or offer to create one (create_project), install the SDK per search_docs, then confirm a test error with search_errors. No code access: give the user the steps.
      - Set up errors, tracing, and logs together unless told otherwise; each has its own included quota.
      - Sentry URL, or issue, event, trace, or replay ID: call get_sentry_resource first.
      - Don't look up the org first; tools default to the user's only org. If a tool asks for one, call find_organizations. \`org/project\` means org and project slugs.
      - search_issues finds grouped problems ("what's broken"); search_errors, search_logs, search_traces, search_metrics, search_profiles, and search_replays find events, counts, and aggregates."
    `);
  });

  it("identifies the server for client UIs", async () => {
    const serverInfo = await withClient(getContext(), async (client) =>
      client.getServerVersion(),
    );

    expect(serverInfo).toEqual({
      name: "Sentry MCP",
      title: "Sentry",
      description:
        "Search and debug Sentry issues, errors, traces, logs, replays, and monitors.",
      websiteUrl: "https://mcp.sentry.dev",
      icons: [
        {
          src: "https://mcp.sentry.dev/sentry-icon.png",
          mimeType: "image/png",
          sizes: ["256x256"],
        },
      ],
      version: LIB_VERSION,
    });
  });

  it("still gates tools by granted access", async () => {
    const toolNames = await listToolNames(
      getContext({ grantedAccess: new Set<Access>(["inspect"]) }),
    );

    expect(toolNames).toContain("get_issue_details");
    expect(toolNames).toContain("get_explore_saved_query");
    expect(toolNames).not.toContain("create_explore_saved_query");
    expect(toolNames).not.toContain("update_explore_saved_query");
    expect(toolNames).not.toContain("create_project");
    expect(toolNames).not.toContain("update_issue");
    expect(toolNames).not.toContain("search_sentry_tools");
    expect(toolNames).not.toContain("execute_sentry_tool");
  });

  it("calls a formerly catalog-only tool directly", async () => {
    const result = await withClient(
      getContext({ grantedAccess: new Set<Access>(["inspect"]) }),
      (client) => client.callTool({ name: "whoami", arguments: {} }),
    );

    expect(result.isError).toBeFalsy();
    expect(getStructuredContent<{ user: { id: string } }>(result).user.id).toBe(
      "123456",
    );
  });

  it.each([
    ["search_errors", "count()"],
    ["search_logs", "count()"],
    ["search_traces", "count()"],
    ["search_metrics", "sum(value,checkout.requests,counter,none)"],
  ])("rejects a top-level interval for %s", async (name, yAxis) => {
    const intervals: (string | null)[] = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events-timeseries/",
        ({ request }) => {
          intervals.push(new URL(request.url).searchParams.get("interval"));
          return HttpResponse.json({ timeSeries: [] });
        },
      ),
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events-dropped/",
        ({ request }) =>
          HttpResponse.json({
            meta: {
              dataset: new URL(request.url).searchParams.get("dataset"),
              start: 0,
              end: 3_600_000,
              interval: 3_600_000,
            },
            droppedEvents: [],
            acceptedEvents: [],
          }),
      ),
    );

    await withClient(getContext(), async (client) => {
      const timeSeries = { axes: [{ yAxis }] };
      const args = { organizationSlug: "test-org", period: "24h", timeSeries };
      const invalid = await client.callTool({
        name,
        arguments: { ...args, interval: "1h" },
      });
      expect(invalid.isError).toBe(true);
      expect(invalid.content).toContainEqual({
        type: "text",
        text: expect.stringContaining("timeSeries.interval"),
      });
      expect(intervals).toEqual([]);

      const valid = await client.callTool({
        name,
        arguments: { ...args, timeSeries: { ...timeSeries, interval: "1h" } },
      });
      expect(valid.isError).toBeFalsy();
      expect(intervals).toEqual(["1h"]);
    });
  });

  it("advertises transformed traces and returns a transformed series", async () => {
    const org = "test-org";
    const yAxis = "avg(span.duration)";
    const interval = 3_600_000;
    const timestamp = Date.UTC(2025, 0, 15);
    mswServer.use(
      http.get(
        `https://sentry.io/api/0/organizations/${org}/events-timeseries/`,
        () =>
          HttpResponse.json({
            timeSeries: [
              {
                yAxis,
                meta: { interval, valueUnit: "millisecond" },
                values: [
                  {
                    timestamp,
                    value: 7,
                    incomplete: false,
                    filled: true,
                    smoothed: false,
                  },
                ],
              },
            ],
          }),
      ),
      http.get(
        `https://sentry.io/api/0/organizations/${org}/events-dropped/`,
        () =>
          HttpResponse.json({
            meta: {
              dataset: "spans",
              start: timestamp,
              end: timestamp + interval,
              interval,
            },
            droppedEvents: [],
            acceptedEvents: [],
          }),
      ),
    );

    const result = await withClient(getContext(), async (client) => {
      const { tools: listed } = await client.listTools();
      const traces = listed.find((tool) => tool.name === "search_traces");
      expect(traces?.inputSchema).toMatchObject({
        properties: {
          timeSeries: {
            properties: {
              axes: {
                items: {
                  properties: {
                    yAxis: {
                      description:
                        expect.stringContaining("p95(span.duration)"),
                    },
                  },
                },
              },
            },
          },
        },
      });
      return await client.callTool({
        name: "search_traces",
        arguments: {
          organizationSlug: org,
          period: "24h",
          timeSeries: { axes: [{ yAxis, transformations: ["fill(locf)"] }] },
        },
      });
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchInlineSnapshot(`
      {
        "executedSearch": {
          "dataset": "spans",
          "fields": [
            "avg(span.duration)",
          ],
          "query": "",
          "sort": null,
          "timeRange": {
            "end": null,
            "start": null,
            "statsPeriod": "24h",
          },
        },
        "notes": [],
        "presentationHint": "Please tell the user this dashboard link is available if they want to open the results in Sentry.",
        "query": "",
        "resultType": "timeSeries",
        "results": [],
        "suggestedActions": [],
        "timeSeries": {
          "ingestion": null,
          "requestedInterval": null,
          "series": [
            {
              "bucketCount": 1,
              "buckets": [
                {
                  "filled": true,
                  "incomplete": false,
                  "lowConfidence": false,
                  "smoothed": false,
                  "time": "2025-01-15T00:00:00.000Z",
                  "value": 7,
                },
              ],
              "intervalMs": 3600000,
              "lowConfidenceBucketCount": 0,
              "maximumBucket": {
                "derivedFromTransformedValues": true,
                "lowConfidence": false,
                "time": "2025-01-15T00:00:00.000Z",
                "value": 7,
              },
              "transformations": [
                "fill(locf)",
              ],
              "valueUnit": "millisecond",
              "yAxis": "avg(span.duration)",
            },
          ],
        },
        "url": "https://test-org.sentry.io/explore/traces/?query=&project=-1&aggregateField=%7B%22yAxes%22%3A%5B%22avg%28span.duration%29%22%5D%2C%22transformations%22%3A%5B%22fill%28locf%29%22%5D%7D&mode=aggregate&aggregateSort=-avg%28span.duration%29&statsPeriod=24h&interval=1h&table=span",
      }
    `);
  });

  it("advertises the metric identity format and returns a transformed series", async () => {
    const org = "test-org";
    const yAxis = "sum(value,requests,counter,none)";
    const interval = 3_600_000;
    const timestamp = Date.UTC(2025, 0, 15);
    mswServer.use(
      http.get(
        `https://sentry.io/api/0/organizations/${org}/events-timeseries/`,
        () =>
          HttpResponse.json({
            timeSeries: [
              {
                yAxis,
                meta: { interval },
                values: [
                  {
                    timestamp,
                    value: 7,
                    incomplete: false,
                    filled: true,
                    smoothed: false,
                  },
                ],
              },
            ],
          }),
      ),
      http.get(
        `https://sentry.io/api/0/organizations/${org}/events-dropped/`,
        () =>
          HttpResponse.json({
            meta: {
              dataset: "tracemetrics",
              start: timestamp,
              end: timestamp + interval,
              interval,
            },
            droppedEvents: [],
            acceptedEvents: [],
          }),
      ),
    );

    const result = await withClient(getContext(), async (client) => {
      const { tools: listed } = await client.listTools();
      const metrics = listed.find((tool) => tool.name === "search_metrics");
      expect(metrics?.inputSchema).toMatchObject({
        properties: {
          timeSeries: {
            properties: {
              axes: {
                items: {
                  properties: {
                    yAxis: {
                      description: expect.stringContaining(
                        "sum(value,request.count,counter,none)",
                      ),
                    },
                  },
                },
              },
            },
          },
        },
      });
      return await client.callTool({
        name: "search_metrics",
        arguments: {
          organizationSlug: org,
          period: "24h",
          timeSeries: { axes: [{ yAxis, transformations: ["fill(locf)"] }] },
        },
      });
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchInlineSnapshot(`
      {
        "executedSearch": {
          "dataset": "metrics",
          "fields": [
            "sum(value,requests,counter,none)",
          ],
          "query": "",
          "sort": null,
          "timeRange": {
            "end": null,
            "start": null,
            "statsPeriod": "24h",
          },
        },
        "notes": [],
        "presentationHint": "Please tell the user this dashboard link is available if they want to open the results in Sentry.",
        "query": "",
        "resultType": "timeSeries",
        "results": [],
        "suggestedActions": [],
        "timeSeries": {
          "ingestion": null,
          "requestedInterval": null,
          "series": [
            {
              "bucketCount": 1,
              "buckets": [
                {
                  "filled": true,
                  "incomplete": false,
                  "lowConfidence": false,
                  "smoothed": false,
                  "time": "2025-01-15T00:00:00.000Z",
                  "value": 7,
                },
              ],
              "intervalMs": 3600000,
              "lowConfidenceBucketCount": 0,
              "maximumBucket": {
                "derivedFromTransformedValues": true,
                "lowConfidence": false,
                "time": "2025-01-15T00:00:00.000Z",
                "value": 7,
              },
              "transformations": [
                "fill(locf)",
              ],
              "valueUnit": null,
              "yAxis": "sum(value,requests,counter,none)",
            },
          ],
        },
        "url": "https://test-org.sentry.io/explore/metrics/?project=-1&statsPeriod=24h&interval=1h&metric=%7B%22metric%22%3A%7B%22name%22%3A%22requests%22%2C%22type%22%3A%22counter%22%2C%22unit%22%3A%22none%22%7D%2C%22query%22%3A%22%22%2C%22aggregateFields%22%3A%5B%7B%22yAxes%22%3A%5B%22sum%28value%2Crequests%2Ccounter%2Cnone%29%22%5D%2C%22transformations%22%3A%5B%22fill%28locf%29%22%5D%7D%5D%2C%22aggregateSortBys%22%3A%5B%5D%2C%22mode%22%3A%22aggregate%22%7D",
      }
    `);
  });

  it("tells clients that the gateway tools were removed", async () => {
    const error = await withClient(getContext(), (client) =>
      client.callTool({
        name: "execute_sentry_tool",
        arguments: { name: "whoami", arguments: {} },
      }),
    ).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: -32602,
      message:
        "MCP error -32602: Tool execute_sentry_tool was removed from the Sentry MCP server. Call Sentry tools directly by name. If they are missing from your tool list, reconnect the Sentry MCP server to refresh it.",
    });
  });
});

// telem/unknown-tool.test.ts covers the span these calls produce.
it("keeps the SDK's not-found error for other unknown tools", async () => {
  const error = await withClient(getContext(), (client) =>
    client.callTool({ name: "not_a_sentry_tool", arguments: {} }),
  ).catch((caught: unknown) => caught);

  expect(error).toMatchObject({
    code: -32602,
    message: "MCP error -32602: Tool not_a_sentry_tool not found",
  });
});

describe("get_transaction_profile", () => {
  const profileArguments = {
    organizationSlug: "sentry-mcp-evals",
    projectSlugOrId: "cloudflare-mcp",
    transactionName: "/api/users",
  };

  async function callProfileTool(name: string, args: Record<string, unknown>) {
    return await withClient(getContext(), (client) =>
      client.callTool({ name, arguments: args }),
    );
  }

  it("is listed without its old name, which OpenAI hosts call with no arguments", async () => {
    const toolNames = await listToolNames(getContext());

    expect(toolNames).toContain("get_transaction_profile");
    expect(toolNames).not.toContain("get_profile");
  });

  it("returns the same result under its old name", async () => {
    const result = await callProfileTool(
      "get_transaction_profile",
      profileArguments,
    );

    expect(result.isError).toBeFalsy();
    expect(getStructuredContent(result)).toMatchObject({
      transactionName: "/api/users",
      period: "7d",
      hasCurrentData: true,
    });
    expect(await callProfileTool("get_profile", profileArguments)).toEqual(
      result,
    );
  });

  it.each([
    ["get_profile", {}],
    ["get_transaction_profile", {}],
    ["get_transaction_profile", { ...profileArguments, transactionName: null }],
    ["get_transaction_profile", { ...profileArguments, transactionName: " " }],
  ])("%s says what to pass for transactionName in %j", async (name, args) => {
    const result = await callProfileTool(name, args);

    expect(result).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "Input validation error: Invalid arguments for tool get_transaction_profile: transactionName: Pass the exact transaction name, such as `/api/users`. Find profiled transactions with search_profiles.",
        },
      ],
    });
  });

  it("keeps the old name unknown when the session has no profile tool", async () => {
    const error = await withClient(
      getContext(),
      (client) =>
        client.callTool({ name: "get_profile", arguments: profileArguments }),
      true,
    ).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: -32602,
      message: "MCP error -32602: Tool get_profile not found",
    });
  });
});
