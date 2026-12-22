import {
  createDefaultEvent,
  mswServer,
  organizationFixture,
  replayDetailsFixture,
  traceFixture,
  traceMetaFixture,
  transactionProfileV1Fixture,
} from "@sentry/mcp-server-mocks";
import { encode as encodePng } from "fast-png";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { getStructuredContent } from "../../test-utils/structured-content";
import { getSnapshotOutputSchema } from "../support/snapshots/summary";
import { getIssueDetailsOutputSchema } from "./get-issue-details";
import { getReplayDetailsOutputSchema } from "./get-replay-details";
import getSentryResource from "./get-sentry-resource.js";
import { resolveDescription } from "../../tools/types.js";

const originalOpenAIApiKey = process.env["OPENAI_API_KEY"];
const originalAnthropicApiKey = process.env["ANTHROPIC_API_KEY"];
const originalOpenRouterApiKey = process.env["OPENROUTER_API_KEY"];
const originalEmbeddedAgentProvider = process.env["EMBEDDED_AGENT_PROVIDER"];

function expectReplayWithDeadClick(result: unknown) {
  const payload = getReplayDetailsOutputSchema.parse(
    getStructuredContent(result),
  );
  expect(payload.replay).toMatchObject({
    id: replayDetailsFixture.id,
    organizationSlug: "sentry-mcp-evals",
  });
  expect(payload.timeline).toMatchObject({
    status: "loaded",
    events: expect.arrayContaining([
      expect.objectContaining({
        label: "dead click",
        target: "div.modal > button.place-order",
      }),
    ]),
  });
}

const baseContext = {
  constraints: {},
  accessToken: "access-token",
  userId: "1",
};

function mockOrganization(org: string) {
  return http.get(`https://sentry.io/api/0/organizations/${org}/`, () =>
    HttpResponse.json({
      ...organizationFixture,
      slug: org,
      links: {
        ...organizationFixture.links,
        regionUrl: "https://sentry.io",
        organizationUrl: `https://${org}.sentry.io`,
      },
    }),
  );
}

function issuePayload(result: unknown) {
  return getIssueDetailsOutputSchema.parse(getStructuredContent(result));
}

function callHandler(params: {
  url?: string;
  resourceType?:
    | "issue"
    | "event"
    | "trace"
    | "replay"
    | "monitor"
    | "snapshot"
    | "dashboard";
  resourceId?: string;
  organizationSlug?: string;
  issueUrl?: string;
  resourceUrl?: string;
  issueId?: string;
  id?: string;
}) {
  return getSentryResource.handler(params, baseContext);
}

function mockMonitorResource({
  apiBaseUrl = "https://sentry.io",
  organizationSlug,
  monitorSlug,
  projectPath,
  projectSlug = "backend",
}: {
  apiBaseUrl?: string;
  organizationSlug: string;
  monitorSlug: string;
  projectPath?: string;
  projectSlug?: string;
}) {
  const organizationMonitorPath = `${apiBaseUrl}/api/0/organizations/${organizationSlug}/monitors/${monitorSlug}/`;
  const projectMonitorPath = `${apiBaseUrl}/api/0/projects/${organizationSlug}/${projectPath ?? projectSlug}/monitors/${monitorSlug}/`;
  const projectId =
    projectPath && /^\d+$/.test(projectPath) ? projectPath : "456";
  const buildMonitor = (slug: string) => ({
    id: "123",
    slug: monitorSlug,
    name: monitorSlug,
    status: "ok",
    project: {
      id: projectId,
      slug,
      name: slug,
    },
    config: {
      schedule: ["crontab", "0 0 * * *"],
    },
  });
  return [
    http.get(organizationMonitorPath, () =>
      HttpResponse.json(buildMonitor("backend")),
    ),
    http.get(
      `${apiBaseUrl}/api/0/projects/${organizationSlug}/${projectSlug}/`,
      () =>
        HttpResponse.json({
          id: projectId,
          slug: projectSlug,
          name: projectSlug,
        }),
    ),
    http.get(`${organizationMonitorPath}checkins/`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${organizationMonitorPath}stats/`, () => HttpResponse.json([])),
    http.get(projectMonitorPath, () =>
      HttpResponse.json(buildMonitor(projectSlug)),
    ),
    http.get(`${projectMonitorPath}checkins/`, () => HttpResponse.json([])),
    http.get(`${projectMonitorPath}stats/`, () => HttpResponse.json([])),
  ];
}

describe("get_sentry_resource", () => {
  beforeEach(() => {
    Reflect.deleteProperty(process.env, "OPENAI_API_KEY");
    Reflect.deleteProperty(process.env, "ANTHROPIC_API_KEY");
    Reflect.deleteProperty(process.env, "OPENROUTER_API_KEY");
    Reflect.deleteProperty(process.env, "EMBEDDED_AGENT_PROVIDER");
  });

  afterAll(() => {
    if (originalOpenAIApiKey === undefined) {
      Reflect.deleteProperty(process.env, "OPENAI_API_KEY");
    } else {
      process.env["OPENAI_API_KEY"] = originalOpenAIApiKey;
    }

    if (originalAnthropicApiKey === undefined) {
      Reflect.deleteProperty(process.env, "ANTHROPIC_API_KEY");
    } else {
      process.env["ANTHROPIC_API_KEY"] = originalAnthropicApiKey;
    }

    if (originalOpenRouterApiKey === undefined) {
      Reflect.deleteProperty(process.env, "OPENROUTER_API_KEY");
    } else {
      process.env["OPENROUTER_API_KEY"] = originalOpenRouterApiKey;
    }

    if (originalEmbeddedAgentProvider === undefined) {
      Reflect.deleteProperty(process.env, "EMBEDDED_AGENT_PROVIDER");
    } else {
      process.env["EMBEDDED_AGENT_PROVIDER"] = originalEmbeddedAgentProvider;
    }
  });

  // ─── URL mode: issue URLs ──────────────────────────────────────────────────
  describe("URL mode — issue URLs", () => {
    it.each([
      {
        issueUrl: "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
      },
      {
        resourceUrl:
          "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
      },
      { organizationSlug: "sentry-mcp-evals", issueId: "cloudflare-mcp-41" },
      { organizationSlug: "sentry-mcp-evals", id: "CLOUDFLARE-MCP-41" },
      { organizationSlug: "sentry-mcp-evals", resourceId: "CLOUDFLARE-MCP-41" },
    ])("resolves issue from alias params %o", async (params) => {
      const result = await callHandler(params);
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
    });

    it("resolves issue from subdomain URL (my-org.sentry.io)", async () => {
      const result = await callHandler({
        url: "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
      });
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
      expect(issuePayload(result).issue.title).toBe(
        "Error: Tool list_organizations is already registered",
      );
    });

    it("resolves issue from path-based org URL (/{org}/issues/)", async () => {
      const result = await callHandler({
        url: "https://sentry.io/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41",
      });
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
    });

    it("resolves issue from /organizations/{org}/ URL", async () => {
      const result = await callHandler({
        url: "https://sentry.io/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41",
      });
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
    });

    it("resolves issue with trailing slash", async () => {
      const result = await callHandler({
        url: "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41/",
      });
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
    });
  });

  // ─── URL mode: event URLs ─────────────────────────────────────────────────
  describe("URL mode — event URLs", () => {
    it("resolves event from /issues/{id}/events/{eventId}", async () => {
      const result = await callHandler({
        url: "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41/events/7ca573c0f4814912aaa9bdc77d1a7d51",
      });
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
      expect(issuePayload(result).event.id).toBe(
        "7ca573c0f4814912aaa9bdc77d1a7d51",
      );
    });

    it("resolves event from path-based org URL", async () => {
      const result = await callHandler({
        url: "https://sentry.io/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/events/7ca573c0f4814912aaa9bdc77d1a7d51",
      });
      expect(issuePayload(result).event.id).toBe(
        "7ca573c0f4814912aaa9bdc77d1a7d51",
      );
    });
  });

  // ─── URL mode: trace URLs ─────────────────────────────────────────────────
  describe("URL mode — trace URLs", () => {
    const traceId = "a4d1aae7216b47ff8117cf4e09ce9d0a";

    function mockTraceEndpoints(org: string) {
      mswServer.use(
        mockOrganization(org),
        http.get(
          `https://sentry.io/api/0/organizations/${org}/trace-meta/${traceId}/`,
          () => HttpResponse.json(traceMetaFixture),
          { once: true },
        ),
        http.get(
          `https://sentry.io/api/0/organizations/${org}/trace/${traceId}/`,
          () => HttpResponse.json(traceFixture),
          { once: true },
        ),
      );
    }

    it("resolves trace from /explore/traces/trace/{traceId}", async () => {
      mockTraceEndpoints("test-org");
      const result = await callHandler({
        url: `https://test-org.sentry.io/explore/traces/trace/${traceId}`,
      });
      expect(result).toContain(`# Trace \`${traceId}\` in **test-org**`);
      expect(result).toContain("**Total Spans**: 112");
    });

    it("resolves trace from /performance/trace/{traceId}", async () => {
      mockTraceEndpoints("test-org");
      const result = await callHandler({
        url: `https://test-org.sentry.io/performance/trace/${traceId}`,
      });
      expect(result).toContain(`# Trace \`${traceId}\` in **test-org**`);
    });

    it("resolves trace with span focus query param", async () => {
      mockTraceEndpoints("test-org");
      const result = await callHandler({
        url: `https://test-org.sentry.io/performance/trace/${traceId}?node=span-aa8e7f3343113fbf`,
      });
      expect(result).toContain(
        `# Span \`aa8e7f3343113fbf\` in Trace \`${traceId}\` in **test-org**`,
      );
      expect(result).toContain(
        "POST https://api.openai.com/v1/chat/completions [http.client · 1708ms · ad0f7c486cc0c787]",
      );
      expect(result).toContain("### Tags");
    });

    it("resolves trace from /organizations/{org}/ path", async () => {
      mockTraceEndpoints("test-org");
      const result = await callHandler({
        url: `https://sentry.io/organizations/test-org/explore/traces/trace/${traceId}`,
      });
      expect(result).toContain(`# Trace \`${traceId}\` in **test-org**`);
    });

    it("returns traces under an active project constraint", async () => {
      mockTraceEndpoints("test-org");
      mswServer.use(
        http.get("https://sentry.io/api/0/projects/test-org/frontend/", () => {
          throw new Error("getProject should not be called for trace lookups");
        }),
      );

      const result = await getSentryResource.handler(
        {
          url: `https://test-org.sentry.io/explore/traces/trace/${traceId}`,
        },
        {
          ...baseContext,
          constraints: {
            organizationSlug: "test-org",
            projectSlug: "frontend",
          },
        },
      );

      expect(result).toContain(`# Trace \`${traceId}\` in **test-org**`);
    });
  });

  // ─── URL mode: profile URLs ───────────────────────────────────────────────
  describe("URL mode — profile URLs", () => {
    it("dispatches transaction profile URLs to get_profile_details", async () => {
      const result = await callHandler({
        url: `https://my-org.sentry.io/explore/profiling/profile/backend/${transactionProfileV1Fixture.profile_id}/flamegraph/`,
      });

      expect(result).toMatchObject({
        structuredContent: {
          profile: {
            profileType: "transaction",
            profileId: transactionProfileV1Fixture.profile_id,
            project: "backend",
            transactionName: "/api/users",
          },
        },
      });
    });

    it("dispatches transaction profile URLs with organizations path", async () => {
      const result = await callHandler({
        url: `https://sentry.io/organizations/my-org/profiling/profile/backend/${transactionProfileV1Fixture.profile_id}/flamegraph/?frameName=handle_request`,
      });

      expect(result).toMatchObject({
        structuredContent: {
          profile: {
            profileId: transactionProfileV1Fixture.profile_id,
            traceId: "a4d1aae7216b47ff8117cf4e09ce9d0a",
          },
        },
      });
    });

    it("dispatches continuous profile URLs to get_profile_details", async () => {
      const result = await callHandler({
        url: "https://my-org.sentry.io/profiling/profile/backend/flamegraph/?profilerId=041bde57b9844e36b8b7e5734efae5f7&start=2024-01-01T00:00:00Z&end=2024-01-01T01:00:00Z",
      });

      expect(result).toMatchObject({
        structuredContent: {
          profile: {
            profileType: "continuous",
            profilerId: "041bde57b9844e36b8b7e5734efae5f7",
          },
        },
      });
    });

    it("rejects profile URLs outside the active constrained project", async () => {
      await expect(
        getSentryResource.handler(
          {
            url: `https://my-org.sentry.io/explore/profiling/profile/frontend/${transactionProfileV1Fixture.profile_id}/flamegraph/`,
          },
          {
            ...baseContext,
            constraints: {
              organizationSlug: "my-org",
              projectSlug: "backend",
            },
          },
        ),
      ).rejects.toThrow(
        'Profile URL is outside the active project constraint. Expected project "backend" but got "frontend".',
      );
    });
  });

  // ─── URL mode: recognized-only types (guidance messages) ──────────────────
  describe("URL mode — recognized types (guidance messages)", () => {
    it("delegates replay URL to get_replay_details", async () => {
      const result = await callHandler({
        url: `https://sentry-mcp-evals.sentry.io/replays/${replayDetailsFixture.id}/`,
      });
      expectReplayWithDeadClick(result);
    });

    it("dispatches monitor URL with a simple slug to get_monitor_details", async () => {
      mswServer.use(
        ...mockMonitorResource({
          organizationSlug: "my-org",
          monitorSlug: "daily-backup",
        }),
      );

      const result = await callHandler({
        url: "https://my-org.sentry.io/crons/daily-backup/",
      });
      expect(getStructuredContent(result)["monitor"]).toMatchObject({
        slug: "daily-backup",
        url: "https://my-org.sentry.io/alerts/rules/crons/backend/daily-backup/details/",
      });
    });

    it("dispatches monitor URL with project/slug path to get_monitor_details", async () => {
      mswServer.use(
        ...mockMonitorResource({
          organizationSlug: "my-org",
          monitorSlug: "my-monitor",
          projectSlug: "my-project",
        }),
      );

      const result = await callHandler({
        url: "https://my-org.sentry.io/crons/my-project/my-monitor/",
      });
      expect(getStructuredContent(result)["monitor"]).toMatchObject({
        slug: "my-monitor",
        url: "https://my-org.sentry.io/alerts/rules/crons/my-project/my-monitor/details/",
      });
    });

    it("dispatches monitor URL with numeric project ID under an active project constraint", async () => {
      mswServer.use(
        ...mockMonitorResource({
          organizationSlug: "my-org",
          monitorSlug: "my-monitor",
          projectPath: "4509109104082945",
          projectSlug: "backend",
        }),
      );

      const result = await getSentryResource.handler(
        {
          url: "https://my-org.sentry.io/crons/4509109104082945/my-monitor/",
        },
        {
          ...baseContext,
          constraints: {
            ...baseContext.constraints,
            projectSlug: "backend",
          },
        },
      );

      expect(getStructuredContent(result)["monitor"]).toMatchObject({
        slug: "my-monitor",
        url: "https://my-org.sentry.io/alerts/rules/crons/backend/my-monitor/details/",
      });
    });

    it("rejects numeric monitor project IDs outside the active project constraint before monitor reads", async () => {
      const paths: string[] = [];
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/projects/my-org/frontend/",
          ({ request }) => {
            paths.push(new URL(request.url).pathname);
            return HttpResponse.json({
              id: "999",
              slug: "frontend",
              name: "frontend",
            });
          },
        ),
        http.get(
          "https://sentry.io/api/0/projects/my-org/4509109104082945/monitors/my-monitor/",
          ({ request }) => {
            paths.push(new URL(request.url).pathname);
            return HttpResponse.json({
              id: "123",
              slug: "my-monitor",
              project: {
                id: "4509109104082945",
                slug: "backend",
                name: "backend",
              },
            });
          },
        ),
      );

      await expect(
        getSentryResource.handler(
          {
            url: "https://my-org.sentry.io/crons/4509109104082945/my-monitor/",
          },
          {
            ...baseContext,
            constraints: {
              ...baseContext.constraints,
              projectSlug: "frontend",
            },
          },
        ),
      ).rejects.toThrow(
        'Monitor is outside the active project constraint. Expected project "frontend".',
      );
      expect(paths).toEqual(["/api/0/projects/my-org/frontend/"]);
    });

    it("dispatches explicit monitor resourceType under an active project constraint", async () => {
      mswServer.use(
        ...mockMonitorResource({
          organizationSlug: "my-org",
          monitorSlug: "my-monitor",
          projectSlug: "backend",
        }),
      );

      const result = await getSentryResource.handler(
        {
          resourceType: "monitor",
          resourceId: "my-monitor",
          organizationSlug: "my-org",
        },
        {
          ...baseContext,
          constraints: {
            ...baseContext.constraints,
            projectSlug: "backend",
          },
        },
      );

      expect(getStructuredContent(result)["monitor"]).toMatchObject({
        slug: "my-monitor",
        url: "https://my-org.sentry.io/alerts/rules/crons/backend/my-monitor/details/",
      });
    });

    it("returns guidance for release URL", async () => {
      const result = await callHandler({
        url: "https://my-org.sentry.io/releases/v1.2.3/",
      });
      expect(result).toMatchInlineSnapshot(`
        "# Release Detected

        **Organization**: my-org
        **Release**: v1.2.3

        To get release information:

        - **View in Sentry**: [Open Release](https://my-org.sentry.io/releases/v1.2.3/)
        - **Find releases**: Use the Sentry tool \`find_releases\` to list releases and their details
        - **Search issues**: Use \`search_issues\` with query \`release:v1.2.3\` to find issues in this release"
      `);
    });

    it("returns guidance for release URL with complex version", async () => {
      const result = await callHandler({
        url: "https://my-org.sentry.io/releases/backend@2024.01.15-abc123/",
      });
      expect(result).toMatchInlineSnapshot(`
        "# Release Detected

        **Organization**: my-org
        **Release**: backend@2024.01.15-abc123

        To get release information:

        - **View in Sentry**: [Open Release](https://my-org.sentry.io/releases/backend%402024.01.15-abc123/)
        - **Find releases**: Use the Sentry tool \`find_releases\` to list releases and their details
        - **Search issues**: Use \`search_issues\` with query \`release:backend@2024.01.15-abc123\` to find issues in this release"
      `);
    });

    it("uses configured host and protocol for self-hosted monitor URL", async () => {
      mswServer.use(
        ...mockMonitorResource({
          apiBaseUrl: "http://sentry.internal:9000",
          organizationSlug: "my-org",
          monitorSlug: "daily-backup",
        }),
      );

      const result = await getSentryResource.handler(
        {
          resourceType: undefined,
          resourceId: undefined,
          organizationSlug: undefined,
          url: "http://sentry.internal:9000/organizations/my-org/crons/daily-backup/",
        },
        {
          ...baseContext,
          sentryHost: "sentry.internal:9000",
          sentryProtocol: "http",
        },
      );
      expect(getStructuredContent(result)["monitor"]).toMatchObject({
        url: "http://sentry.internal:9000/organizations/my-org/alerts/rules/crons/backend/daily-backup/details/",
      });
    });

    it("uses configured host and protocol for self-hosted release URL", async () => {
      const result = await getSentryResource.handler(
        {
          resourceType: undefined,
          resourceId: undefined,
          organizationSlug: undefined,
          url: "http://sentry.internal:9000/organizations/my-org/releases/v1.2.3/",
        },
        {
          ...baseContext,
          sentryHost: "sentry.internal:9000",
          sentryProtocol: "http",
        },
      );
      expect(result).toContain(
        "[Open Release](http://sentry.internal:9000/organizations/my-org/releases/v1.2.3/)",
      );
    });
  });

  // ─── URL mode: dashboard URLs ──────────────────────────────────────────────
  describe("URL mode — dashboard URLs", () => {
    it("dispatches dashboard URL to get_dashboard_details", async () => {
      const result = await callHandler({
        url: "https://sentry-mcp-evals.sentry.io/dashboard/101/",
      });
      expect(getStructuredContent(result)["dashboard"]).toMatchObject({
        id: "101",
        title: "Errors Overview",
      });
    });

    it("dispatches explicit dashboard resourceType to get_dashboard_details by ID", async () => {
      const result = await callHandler({
        resourceType: "dashboard",
        resourceId: "101",
        organizationSlug: "sentry-mcp-evals",
      });
      expect(getStructuredContent(result)["dashboard"]).toMatchObject({
        id: "101",
        title: "Errors Overview",
      });
    });

    it("dispatches explicit dashboard resourceType to get_dashboard_details by title", async () => {
      const result = await callHandler({
        resourceType: "dashboard",
        resourceId: "Errors Overview",
        organizationSlug: "sentry-mcp-evals",
      });
      expect(getStructuredContent(result)["dashboard"]).toMatchObject({
        id: "101",
        title: "Errors Overview",
      });
    });

    it("rejects dashboard URL when get_dashboard_details is not available", async () => {
      await expect(
        getSentryResource.handler(
          { url: "https://sentry-mcp-evals.sentry.io/dashboard/101/" },
          {
            ...baseContext,
            availableToolNames: new Set(["get_sentry_resource"]),
          },
        ),
      ).rejects.toThrow("Dashboard resources require inspect access");
    });
  });

  // ─── URL mode: alert URLs ──────────────────────────────────────────────────
  describe("URL mode — alert URLs", () => {
    it("dispatches an alert notification URL to get_alert_rule by Alert ID", async () => {
      const reads: string[] = [];
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/workflows/:id/project-scope/",
          () =>
            HttpResponse.json({ projectIds: [], includesAllProjects: true }),
        ),
        http.get(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/workflows/:id/",
          ({ params }) => {
            reads.push(`workflow:${String(params["id"])}`);
            return HttpResponse.json({
              id: "852660",
              name: "Noisy errors",
              enabled: true,
              config: { frequency: 30 },
              environment: null,
              detectorIds: [],
              owner: null,
              dateCreated: "2026-01-02T03:04:05.000Z",
              dateUpdated: "2026-01-02T04:04:05.000Z",
              triggers: { id: "trigger-1", logicType: "any", conditions: [] },
              actionFilters: [],
            });
          },
        ),
      );

      const result = await callHandler({
        url: "https://sentry-mcp-evals.sentry.io/monitors/alerts/852660/",
      });

      expect(getStructuredContent(result)).toMatchObject({
        alertRule: { id: "852660", name: "Noisy errors" },
      });
      expect(reads).toEqual(["workflow:852660"]);
    });
  });

  // ─── URL mode: metric alert URLs ───────────────────────────────────────────
  describe("URL mode — metric alert URLs", () => {
    const metricAlertUrl =
      "https://sentry-mcp-evals.sentry.io/alerts/rules/details/456/?alert=10606471897&referrer=metric-alert-slack";

    it("dispatches a metric alert notification URL to get_alert_rule", async () => {
      const reads: string[] = [];
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/alert-rule-detector/",
          ({ request }) => {
            reads.push(
              `mapping:${new URL(request.url).searchParams.get("alert_rule_id")}`,
            );
            return HttpResponse.json({ detectorId: "789" });
          },
        ),
        http.get(
          "https://sentry.io/api/0/organizations/sentry-mcp-evals/detectors/:id/",
          ({ params }) => {
            reads.push(`detector:${String(params["id"])}`);
            return HttpResponse.json({
              id: "789",
              alertRuleId: 456,
              name: "Error count",
              type: "metric_issue",
              workflowIds: [],
              dateCreated: "2025-01-01T00:00:00.000Z",
              dateUpdated: "2025-01-01T00:00:00.000Z",
              projectId: "4509109104082945",
              enabled: true,
              config: { detectionType: "static" },
              conditionGroup: {
                logicType: "any",
                conditions: [
                  { type: "gt", comparison: 10, conditionResult: 75 },
                ],
              },
              dataSources: [],
            });
          },
        ),
      );

      const result = await callHandler({ url: metricAlertUrl });

      expect(getStructuredContent(result)).toMatchObject({
        metricMonitor: { id: "789", name: "Error count" },
      });
      expect(reads).toEqual(["mapping:456", "detector:789"]);
    });

    it("rejects a metric alert URL when get_alert_rule is not available", async () => {
      await expect(
        getSentryResource.handler(
          { url: metricAlertUrl },
          {
            ...baseContext,
            availableToolNames: new Set(["get_sentry_resource"]),
          },
        ),
      ).rejects.toThrow("Metric alert resources require inspect access");
    });
  });

  // ─── URL mode: error cases ────────────────────────────────────────────────
  describe("URL mode — error cases", () => {
    it("throws for unsupported URL path (settings)", async () => {
      await expect(
        callHandler({
          url: "https://sentry-mcp-evals.sentry.io/settings/projects/",
        }),
      ).rejects.toThrow("Could not determine resource type from URL");
    });

    it("throws helpful error for performance summary URL with transaction", async () => {
      await expect(
        callHandler({
          url: "https://my-org.sentry.io/performance/summary/?transaction=/api/users",
        }),
      ).rejects.toThrow(
        'Detected a performance summary URL for transaction "/api/users"',
      );
    });

    it("throws helpful error for encoded transaction names", async () => {
      await expect(
        callHandler({
          url: "https://my-org.sentry.io/performance/summary/?transaction=%2Fapi%2F0%2Forganizations",
        }),
      ).rejects.toThrow("Detected a performance summary URL for transaction");
    });
  });

  // ─── URL mode with resourceType override ──────────────────────────────────
  describe("URL mode with resourceType override", () => {
    it("same resourceType as detected type just passes through (issue)", async () => {
      const result = await callHandler({
        url: "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
        resourceType: "issue",
      });
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
    });

    it("rejects unsupported override (issue on trace URL)", async () => {
      await expect(
        callHandler({
          url: "https://test-org.sentry.io/explore/traces/trace/a4d1aae7216b47ff8117cf4e09ce9d0a",
          resourceType: "issue",
        }),
      ).rejects.toThrow("Cannot override URL type with resourceType 'issue'");
    });
  });

  // ─── By type and ID ─────────────────────────────────────────────────────────
  describe("By type and ID", () => {
    it("fetches issue by shortId", async () => {
      const result = await callHandler({
        resourceType: "issue",
        organizationSlug: "sentry-mcp-evals",
        resourceId: "CLOUDFLARE-MCP-41",
      });
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
    });

    it("uppercases issue resourceId", async () => {
      const result = await callHandler({
        resourceType: "issue",
        organizationSlug: "sentry-mcp-evals",
        resourceId: "cloudflare-mcp-41",
      });
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
    });

    it("fetches event by eventId", async () => {
      const result = await callHandler({
        resourceType: "event",
        organizationSlug: "sentry-mcp-evals",
        resourceId: "7ca573c0f4814912aaa9bdc77d1a7d51",
      });
      expect(issuePayload(result).issue.shortId).toBe("CLOUDFLARE-MCP-41");
      expect(issuePayload(result).event.id).toBe(
        "7ca573c0f4814912aaa9bdc77d1a7d51",
      );
      expect(issuePayload(result).event.user?.geo).toMatchObject({
        countryCode: "US",
      });
    });

    it("fetches trace by traceId", async () => {
      const traceId = "a4d1aae7216b47ff8117cf4e09ce9d0a";

      mswServer.use(
        mockOrganization("test-org"),
        http.get(
          `https://sentry.io/api/0/organizations/test-org/trace-meta/${traceId}/`,
          () => HttpResponse.json(traceMetaFixture),
          { once: true },
        ),
        http.get(
          `https://sentry.io/api/0/organizations/test-org/trace/${traceId}/`,
          () => HttpResponse.json(traceFixture),
          { once: true },
        ),
      );

      const result = await callHandler({
        resourceType: "trace",
        organizationSlug: "test-org",
        resourceId: traceId,
      });
      expect(result).toContain(`# Trace \`${traceId}\` in **test-org**`);
      expect(result).toContain("**Total Spans**: 112");
      expect(result).toContain("**Errors**: 0");
    });

    it("fetches replay by replayId", async () => {
      const result = await callHandler({
        resourceType: "replay",
        organizationSlug: "sentry-mcp-evals",
        resourceId: replayDetailsFixture.id,
      });
      expectReplayWithDeadClick(result);
    });

    it("fetches snapshot by snapshot ID", async () => {
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry/preprodartifacts/snapshots/55/",
          ({ request }) => {
            const url = new URL(request.url);
            expect(url.searchParams.get("compact_metadata")).toBe("true");
            return HttpResponse.json({
              comparison_type: "diff",
              state: "visible",
              project_id: "1",
              images: [],
              changed: [],
              added: [],
              removed: [],
              renamed: [],
              errored: [],
              total_count: 0,
              changed_count: 0,
              added_count: 0,
              removed_count: 0,
              renamed_count: 0,
              unchanged_count: 0,
              errored_count: 0,
              skipped_count: 0,
            });
          },
          { once: true },
        ),
      );

      const result = await callHandler({
        resourceType: "snapshot",
        organizationSlug: "sentry",
        resourceId: "55",
      });
      const snapshot = getSnapshotOutputSchema.parse(
        getStructuredContent(result),
      );
      expect(snapshot.snapshotId).toBe("55");
      expect(snapshot.url).toBe(
        "https://sentry.sentry.io/preprod/snapshots/55/",
      );
      expect(snapshot.counts.total).toBe(0);
      expect(snapshot.responseNotes).toEqual([
        "Use the Sentry tool `get_snapshot_image(organizationSlug='sentry', snapshotId='55', imageIdentifier='<imageFileName>')` to view one image preview; pass its imageFileName as imageIdentifier.",
        "Use the Sentry tool `get_snapshot_image(organizationSlug='sentry', snapshotId='55', imageIdentifier='<imageFileName>', imageResolution='full')` to fetch original full-resolution image bytes",
      ]);
    });

    it("fetches snapshot by URL and preserves no-diff image inventory compatibility", async () => {
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry/preprodartifacts/snapshots/55/",
          () =>
            HttpResponse.json({
              comparison_type: "diff",
              state: "visible",
              images: [
                {
                  display_name: "No Change Login",
                  group: "auth",
                  image_file_name: "snapshots-iphone-16/no_change_login.png",
                },
              ],
              changed: [],
              added: [],
              removed: [],
              renamed: [],
              errored: [],
              unchanged: [],
              skipped: [],
              total_count: 1,
            }),
          { once: true },
        ),
      );

      const result = await callHandler({
        url: "https://sentry.sentry.io/preprod/snapshots/55/",
      });

      const snapshot = getSnapshotOutputSchema.parse(
        getStructuredContent(result),
      );
      expect(snapshot.snapshotId).toBe("55");
      expect(snapshot.images).toEqual([
        {
          group: "auth",
          images: [
            {
              imageFileName: "snapshots-iphone-16/no_change_login.png",
              displayName: "No Change Login",
            },
          ],
        },
      ]);
    });

    it("fetches a size analysis by comparison URL", async () => {
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry/preprodartifacts/2017110/size-analysis/",
          ({ request }) => {
            expect(
              new URL(request.url).searchParams.get("baseArtifactId"),
            ).toBe("1892387");
            return HttpResponse.json({
              buildId: "2017110",
              state: "COMPLETED",
              appInfo: { appId: "com.example.app", version: "5.84.0" },
              errorMessage: null,
              downloadSize: 173_300_000,
              installSize: 435_600_000,
              insights: null,
              appComponents: null,
              baseBuildId: null,
              comparisons: null,
            });
          },
        ),
      );

      const result = await callHandler({
        url: "https://sentry.sentry.io/preprod/size/compare/2017110/1892387/",
      });

      expect(getStructuredContent(result)).toMatchObject({
        buildId: "2017110",
        downloadSizeBytes: 173_300_000,
      });
    });

    it("rejects a size analysis URL when get_size_analysis is not available", async () => {
      await expect(
        getSentryResource.handler(
          { url: "https://sentry.sentry.io/preprod/size/2017110/" },
          {
            ...baseContext,
            availableToolNames: new Set(["get_sentry_resource"]),
          },
        ),
      ).rejects.toThrow("Size analysis resources require inspect access");
    });

    it("rejects a size analysis URL in a project-scoped session", async () => {
      await expect(
        getSentryResource.handler(
          { url: "https://sentry.sentry.io/preprod/size/2017110/" },
          {
            ...baseContext,
            constraints: {
              organizationSlug: "sentry",
              projectSlug: "ios-app",
            },
          },
        ),
      ).rejects.toThrow("not available in a project-scoped session");
    });

    it("fetches snapshot image by snapshot URL selectedSnapshot query", async () => {
      const validPng = encodePng({
        width: 1,
        height: 1,
        data: new Uint8Array([255, 0, 0, 255]),
        depth: 8,
        channels: 4,
      });

      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/sentry/preprodartifacts/snapshots/55/images/login_screen.png/",
          () =>
            HttpResponse.json({
              image_file_name: "login_screen.png",
              comparison_status: "added",
              head_image: {
                image_file_name: "login_screen.png",
                image_url:
                  "/api/0/organizations/sentry/preprodartifacts/snapshots/55/images/head.png/download/",
              },
              base_image: null,
              diff_image_url: null,
            }),
          { once: true },
        ),
        http.get(
          "https://sentry.io/api/0/organizations/sentry/preprodartifacts/snapshots/55/images/head.png/download/",
          () =>
            new HttpResponse(validPng, {
              headers: { "Content-Type": "image/png" },
            }),
          { once: true },
        ),
      );

      const result = await callHandler({
        url: "https://sentry.sentry.io/preprod/snapshots/55/?selectedSnapshot=login_screen.png",
      });

      expect(Array.isArray(result)).toBe(true);
      if (!Array.isArray(result)) {
        throw new Error("Expected snapshot image result parts");
      }
      expect(result[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining("**Image Resolution**: preview"),
      });
      expect(result[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining(
          "Use the Sentry tool `get_snapshot_image` for full-resolution image bytes",
        ),
      });
    });
  });

  // ─── Validation errors ────────────────────────────────────────────────────
  describe("Validation errors", () => {
    it("throws when neither url nor resourceType provided", async () => {
      await expect(
        callHandler({ organizationSlug: "my-org", resourceId: "my-cron-job" }),
      ).rejects.toThrow("Either `url` or `resourceType` must be provided");
    });

    it("throws when organizationSlug missing for explicit mode", async () => {
      await expect(
        callHandler({ resourceType: "issue", resourceId: "PROJECT-123" }),
      ).rejects.toThrow("`organizationSlug` is required when not using a URL");
    });

    it("throws when resourceId missing for issue type", async () => {
      await expect(
        callHandler({
          resourceType: "issue",
          organizationSlug: "my-org",
        }),
      ).rejects.toThrow("`resourceId` is required when not using a URL");
    });

    it("throws when resourceId missing for event type", async () => {
      await expect(
        callHandler({
          resourceType: "event",
          organizationSlug: "my-org",
        }),
      ).rejects.toThrow("`resourceId` is required when not using a URL");
    });

    it("throws when resourceId missing for trace type", async () => {
      await expect(
        callHandler({
          resourceType: "trace",
          organizationSlug: "my-org",
        }),
      ).rejects.toThrow("`resourceId` is required when not using a URL");
    });

    it("rejects a malformed trace ID before calling Sentry", async () => {
      await expect(
        callHandler({
          resourceType: "trace",
          organizationSlug: "my-org",
          resourceId: "not-a-trace",
        }),
      ).rejects.toThrow("Trace ID must be a 32-character hexadecimal string");
    });

    it("throws when resourceId missing for snapshot type", async () => {
      await expect(
        callHandler({
          resourceType: "snapshot",
          organizationSlug: "my-org",
        }),
      ).rejects.toThrow("`resourceId` is required when not using a URL");
    });

    it("throws for unsupported explicit resourceType (profile)", async () => {
      await expect(
        callHandler({
          resourceType: "profile" as "issue",
          organizationSlug: "my-org",
          resourceId: "something",
        }),
      ).rejects.toThrow("Invalid resourceType: profile");
    });

    it("accepts replay as explicit resourceType", async () => {
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/my-org/",
          () =>
            HttpResponse.json({
              ...organizationFixture,
              slug: "my-org",
              links: {
                ...organizationFixture.links,
                regionUrl: "https://us.sentry.io",
                organizationUrl: "https://my-org.sentry.io",
              },
            }),
          { once: true },
        ),
        http.get(
          "https://us.sentry.io/api/0/organizations/my-org/replays/something/",
          () =>
            HttpResponse.json({
              data: {
                id: "something",
                project_id: "123",
                started_at: "2025-04-07T12:00:00.000Z",
                finished_at: "2025-04-07T12:05:00.000Z",
                duration: 300,
                is_archived: true,
                count_segments: 0,
                count_errors: 0,
                count_warnings: 0,
                count_infos: 0,
                count_dead_clicks: 0,
                count_rage_clicks: 0,
                count_urls: 0,
                urls: [],
                trace_ids: [],
                error_ids: [],
                browser: {},
                os: {},
                device: {},
                sdk: {},
                user: {},
              },
            }),
          { once: true },
        ),
      );

      const result = await callHandler({
        resourceType: "replay",
        organizationSlug: "my-org",
        resourceId: "something",
      });
      const payload = getReplayDetailsOutputSchema.parse(
        getStructuredContent(result),
      );
      expect(payload.replay).toMatchObject({
        id: "something",
        organizationSlug: "my-org",
      });
    });
  });

  // ─── Tool metadata ────────────────────────────────────────────────────────
  describe("Tool metadata", () => {
    it("is stable by default", () => {
      expect(getSentryResource.experimental).toBeUndefined();
    });

    it("has read-only annotation", () => {
      expect(getSentryResource.annotations.readOnlyHint).toBe(true);
    });

    it("belongs to inspect access", () => {
      expect(getSentryResource.access).toContain("inspect");
    });

    it("exposes the expected input schema", () => {
      const schemaKeys = Object.keys(getSentryResource.inputSchema);
      expect(schemaKeys).toEqual([
        "url",
        "resourceType",
        "resourceId",
        "organizationSlug",
        "packageNames",
        "issueUrl",
        "resourceUrl",
        "issueId",
        "id",
      ]);
    });

    it("omits dashboard hints when get_dashboard_details is unavailable", () => {
      const desc = resolveDescription(getSentryResource.description, {
        experimentalMode: false,
        availableToolNames: new Set([
          "get_sentry_resource",
          "get_monitor_details",
        ]),
      });
      expect(desc).not.toContain("dashboard");
      expect(desc).toContain("monitor");
    });

    it("includes dashboard hints when get_dashboard_details is available", () => {
      const desc = resolveDescription(getSentryResource.description, {
        experimentalMode: false,
        availableToolNames: new Set([
          "get_sentry_resource",
          "get_monitor_details",
          "get_dashboard_details",
        ]),
      });
      expect(desc).toContain("dashboards");
    });

    it("advertises metric alerts only when get_alert_rule is available", () => {
      const withoutAlertRule = resolveDescription(
        getSentryResource.description,
        {
          experimentalMode: false,
          availableToolNames: new Set(["get_sentry_resource"]),
        },
      );
      const withAlertRule = resolveDescription(getSentryResource.description, {
        experimentalMode: false,
        availableToolNames: new Set(["get_sentry_resource", "get_alert_rule"]),
      });
      expect(withoutAlertRule).not.toContain("metric alerts");
      expect(withAlertRule).toContain("metric alerts");
    });

    it("omits monitor hints when get_monitor_details is unavailable", () => {
      const desc = resolveDescription(getSentryResource.description, {
        experimentalMode: false,
        availableToolNames: new Set([
          "get_sentry_resource",
          "get_dashboard_details",
        ]),
      });
      expect(desc).not.toContain("monitor");
      expect(desc).toContain("dashboard");
    });
  });
});

describe("event package selection", () => {
  beforeEach(() => mswServer.resetHandlers());
  afterEach(() => mswServer.resetHandlers());
  const eventId = "7ca573c0f4814912aaa9bdc77d1a7d51";

  it.each([
    {
      resourceType: "event" as const,
      organizationSlug: "sentry-mcp-evals",
      resourceId: eventId,
    },
    {
      url: `https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41/events/${eventId}/`,
    },
  ])(
    "forwards selected packages through the event reader (%j)",
    async (params) => {
      mswServer.use(
        http.get(
          `https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/6507376925/events/${eventId}/`,
          () =>
            HttpResponse.json({
              ...createDefaultEvent({ id: eventId, contexts: {} }),
              packages: { example: "1.2.3", unrelated: "9.9.9" },
              formatted: {
                format: "markdown",
                content: "### Message\n\nSynthetic event",
              },
            }),
        ),
      );
      const result = await getSentryResource.handler(
        { ...params, packageNames: ["example"] },
        baseContext,
      );
      expect(JSON.stringify(result)).not.toContain("unrelated");
      expect(result).toMatchInlineSnapshot(`
        {
          "structuredContent": {
            "aiConversations": null,
            "codeLocation": null,
            "event": {
              "contexts": null,
              "crashedThread": null,
              "csp": null,
              "evidence": null,
              "exceptions": null,
              "extra": null,
              "id": "7ca573c0f4814912aaa9bdc77d1a7d51",
              "message": "Something went wrong",
              "metricAlert": null,
              "occurredAt": "2025-10-02T12:00:00.000Z",
              "packageVersions": {
                "metadataAvailable": true,
                "packages": [
                  {
                    "name": "example",
                    "status": "recorded",
                    "truncated": false,
                    "version": "1.2.3",
                  },
                ],
              },
              "performance": null,
              "platform": "python",
              "request": null,
              "stacktrace": null,
              "tags": [
                {
                  "key": "level",
                  "value": "error",
                },
                {
                  "key": "environment",
                  "value": "production",
                },
              ],
              "threadCount": 0,
              "threads": null,
              "type": "default",
              "user": null,
            },
            "externalIssues": null,
            "issue": {
              "assignedTo": "Jane Developer",
              "culprit": "Object.fetch(index)",
              "firstSeen": "2025-04-03T22:51:19.403000Z",
              "issueCategory": "error",
              "issueType": "error",
              "lastSeen": "2025-04-12T11:34:11Z",
              "location": null,
              "occurrences": 25,
              "platform": "javascript",
              "project": "CLOUDFLARE-MCP",
              "queryPattern": null,
              "seerActionability": null,
              "shortId": "CLOUDFLARE-MCP-41",
              "status": "unresolved",
              "substatus": "ongoing",
              "title": "Error: Tool list_organizations is already registered",
              "url": "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
              "usersImpacted": 1,
            },
            "relatedIssues": {
              "investigations": [],
              "issues": [
                {
                  "project": "CLOUDFLARE-MCP",
                  "relations": [
                    "similar_stacktrace",
                    "same_trace",
                  ],
                  "shortId": "CLOUDFLARE-MCP-42",
                  "status": "resolved",
                  "title": "Error: Tool list_projects is already registered",
                },
                {
                  "project": "web",
                  "relations": [
                    "same_trace",
                  ],
                  "shortId": "WEB-1A2",
                  "status": "unresolved",
                  "title": "TypeError: Failed to fetch",
                },
              ],
              "unavailableTypes": [],
            },
            "replays": null,
            "seer": null,
            "sideQuests": [
              {
                "docs": "https://docs.sentry.io/platforms/python/configuration/options/#attach_stacktrace",
                "id": "missing_stack_trace",
                "tip": "This event was captured as a message, which has no stack trace. Report caught errors with \`sentry_sdk.capture_exception(e)\` instead, or set \`attach_stacktrace=True\` to attach the current stack to messages.",
              },
              {
                "docs": "https://docs.sentry.io/platforms/python/enriching-events/identify-user/",
                "id": "missing_user_identity",
                "tip": "The event has no user, so it doesn't count toward Users Impacted. Call \`sentry_sdk.set_user({"id": user.id})\` after sign-in; an opaque ID is enough.",
              },
            ],
            "suggestedActions": [
              {
                "arguments": {
                  "issueId": "CLOUDFLARE-MCP-41",
                  "organizationSlug": "sentry-mcp-evals",
                },
                "reason": "List every related issue with its similarity score before resolving or ignoring this one.",
                "toolName": "find_related_issues",
                "type": "tool_call",
              },
              {
                "arguments": {
                  "issueId": "CLOUDFLARE-MCP-41",
                  "organizationSlug": "sentry-mcp-evals",
                },
                "reason": "Chart this issue's events and affected users over time.",
                "toolName": "render_issue_chart",
                "type": "tool_call",
              },
              {
                "arguments": {
                  "issueUrl": "https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41",
                },
                "reason": "Read the breadcrumb trail leading up to this event.",
                "toolName": "get_issue_breadcrumbs",
                "type": "tool_call",
              },
            ],
            "suspectCommit": null,
          },
        }
      `);
    },
  );

  it("returns selected packages when an event URL resolves to structured output", async () => {
    mswServer.use(
      http.get(
        `https://sentry.io/api/0/organizations/sentry-mcp-evals/issues/6507376925/events/${eventId}/`,
        () =>
          HttpResponse.json({
            ...createDefaultEvent({ id: eventId, contexts: {} }),
            packages: { example: "1.2.3", unrelated: "9.9.9" },
            formatted: {
              format: "json",
              content: JSON.stringify({ message: "Synthetic event" }),
            },
          }),
      ),
    );
    const result = await getSentryResource.handler(
      {
        url: `https://sentry-mcp-evals.sentry.io/issues/CLOUDFLARE-MCP-41/events/${eventId}/`,
        packageNames: ["example"],
      },
      { ...baseContext, experimentalMode: true },
    );
    const payload = getIssueDetailsOutputSchema.parse(
      getStructuredContent(result),
    );
    expect(payload.event.packageVersions).toEqual({
      metadataAvailable: true,
      packages: [
        {
          name: "example",
          status: "recorded",
          version: "1.2.3",
          truncated: false,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("unrelated");
  });

  it("rejects latest instead of an exact event ID", async () => {
    await expect(
      getSentryResource.handler(
        {
          resourceType: "event",
          organizationSlug: "sentry-mcp-evals",
          resourceId: "latest",
          packageNames: ["example"],
        },
        baseContext,
      ),
    ).rejects.toThrow("32-character hexadecimal event ID");
  });

  it("rejects package selection for other resource types", async () => {
    await expect(
      getSentryResource.handler(
        {
          resourceType: "issue",
          organizationSlug: "sentry-mcp-evals",
          resourceId: "CLOUDFLARE-MCP-41",
          packageNames: ["example"],
        },
        baseContext,
      ),
    ).rejects.toThrow("requires an event URL");
  });
});
