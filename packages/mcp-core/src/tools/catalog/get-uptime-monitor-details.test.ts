import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import getUptimeMonitorDetails, {
  getUptimeMonitorDetailsOutputSchema,
} from "./get-uptime-monitor-details.js";

function getOutput(result: unknown) {
  assertStructuredOnlyResult(result);
  const content = getStructuredContent(result);
  const parsed = getUptimeMonitorDetailsOutputSchema.parse(content);
  expect(parsed).toEqual(content);
  return parsed;
}

const context = {
  constraints: {
    organizationSlug: null,
  },
  accessToken: "access-token",
  userId: "1",
};

describe("get_uptime_monitor_details", () => {
  it("serializes uptime monitor details without leaking secrets", async () => {
    const result = await getUptimeMonitorDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: "cloudflare-mcp",
        uptimeMonitorId: "4509100000001001",
        period: "24h",
        checkLimit: 10,
      },
      context,
    );

    const output = getOutput(result);
    expect(output).toMatchInlineSnapshot(`
      {
        "checks": [
          {
            "durationMs": 142,
            "environment": "production",
            "httpStatusCode": 200,
            "region": "US East",
            "status": "success",
            "statusReason": null,
            "time": "2025-04-14T02:00:13.000Z",
          },
          {
            "durationMs": 5000,
            "environment": "production",
            "httpStatusCode": null,
            "region": "US East",
            "status": "failure_incident",
            "statusReason": "timeout",
            "time": "2025-04-14T01:59:13.000Z",
          },
        ],
        "monitor": {
          "assertion": null,
          "downtimeThreshold": 3,
          "environment": "production",
          "hasRequestBody": true,
          "headers": [
            {
              "name": "Accept",
              "value": "application/json",
            },
            {
              "name": "Authorization",
              "value": "[REDACTED]",
            },
          ],
          "id": "4509100000001001",
          "intervalSeconds": 60,
          "method": "GET",
          "name": "API Health",
          "owner": "the-goats",
          "projectSlug": "cloudflare-mcp",
          "recoveryThreshold": 1,
          "responseCaptureEnabled": true,
          "status": "active",
          "timeoutMs": 5000,
          "traceSampling": false,
          "uptimeStatus": "ok",
          "url": "https://example.com/health",
          "webUrl": "https://sentry-mcp-evals.sentry.io/monitors/4509100000001001/",
        },
      }
    `);
    const text = JSON.stringify(output);
    expect(text).not.toContain("secret-token");
    expect(text).not.toContain("should-not-appear");
    expect(output.monitor.hasRequestBody).toBe(true);
  });

  it("returns the configured assertion tree as stored", async () => {
    // Shape of DEFAULT_2XX_STATUS_ASSERTION in sentry/uptime/types.py.
    const assertion = {
      root: {
        op: "and",
        children: [
          {
            op: "status_code_check",
            operator: { cmp: "greater_than" },
            value: 199,
          },
          {
            op: "status_code_check",
            operator: { cmp: "less_than" },
            value: 300,
          },
        ],
      },
    };
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/uptime/4509100000001001/",
        () =>
          HttpResponse.json({
            id: "4509100000001001",
            projectSlug: "cloudflare-mcp",
            environment: null,
            name: "API Health",
            status: "active",
            uptimeStatus: 1,
            url: "https://example.com/health",
            method: "GET",
            body: null,
            headers: [],
            intervalSeconds: 60,
            timeoutMs: 5000,
            assertion,
          }),
      ),
      http.get(
        "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/uptime/4509100000001001/checks/",
        () => HttpResponse.json([]),
      ),
    );

    const result = await getUptimeMonitorDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: "cloudflare-mcp",
        uptimeMonitorId: "4509100000001001",
        period: "24h",
        checkLimit: 10,
      },
      context,
    );

    expect(getOutput(result).monitor.assertion).toEqual(assertion);
  });

  it("skips malformed short header arrays", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/uptime/4509100000001001/",
        () =>
          HttpResponse.json({
            id: "4509100000001001",
            projectSlug: "cloudflare-mcp",
            environment: null,
            name: "API Health",
            status: "active",
            uptimeStatus: 1,
            url: "https://example.com/health",
            method: "GET",
            body: null,
            headers: [["Authorization"], ["X-Custom", "ok"]],
            intervalSeconds: 60,
            timeoutMs: 5000,
          }),
      ),
      http.get(
        "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/uptime/4509100000001001/checks/",
        () => HttpResponse.json([]),
      ),
    );

    const result = await getUptimeMonitorDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: "cloudflare-mcp",
        uptimeMonitorId: "4509100000001001",
        period: "24h",
        checkLimit: 10,
      },
      context,
    );

    expect(getOutput(result).monitor.headers).toEqual([
      { name: "X-Custom", value: "ok" },
    ]);
  });

  describe("when the check list is empty", () => {
    const monitorUrl =
      "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/uptime/4509100000001001/checks/";
    const summaryUrl =
      "https://sentry.io/api/0/organizations/sentry-mcp-evals/uptime-summary/";
    const summary = {
      totalChecks: 46,
      failedChecks: 0,
      downtimeChecks: 0,
      missedWindowChecks: 0,
      avgDurationUs: 120000,
    };

    function callTool(
      params: { period?: string; start?: string; end?: string } = {
        period: "2h",
      },
    ) {
      return getUptimeMonitorDetails.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          projectSlug: "cloudflare-mcp",
          uptimeMonitorId: "4509100000001001",
          checkLimit: 10,
          ...params,
        },
        context,
      );
    }

    it("says the monitor runs checks when the summary counts them", async () => {
      let summaryQuery: URLSearchParams | undefined;
      mswServer.use(
        http.get(monitorUrl, () => HttpResponse.json([])),
        http.get(summaryUrl, ({ request }) => {
          summaryQuery = new URL(request.url).searchParams;
          return HttpResponse.json({ "4509100000001001": summary });
        }),
      );

      const output = getOutput(await callTool());

      expect(output.checks).toEqual([]);
      expect(output.notes).toMatchInlineSnapshot(`
        [
          "Sentry returned no check details for this range, but its uptime summary counts 46 checks (0 failed) in the same range. The monitor is running checks. Sentry could not list them, so do not report that no checks ran.",
        ]
      `);
      expect(summaryQuery?.get("uptimeDetectorId")).toBe("4509100000001001");
      expect(summaryQuery?.get("statsPeriod")).toBe("2h");
    });

    it("asks the summary for the same absolute range", async () => {
      let summaryQuery: URLSearchParams | undefined;
      mswServer.use(
        http.get(monitorUrl, () => HttpResponse.json([])),
        http.get(summaryUrl, ({ request }) => {
          summaryQuery = new URL(request.url).searchParams;
          return HttpResponse.json({ "4509100000001001": summary });
        }),
      );

      await callTool({
        start: "2026-12-11T00:00:00.000Z",
        end: "2026-12-11T02:00:00.000Z",
      });

      expect(summaryQuery?.get("statsPeriod")).toBeNull();
      expect(summaryQuery?.get("start")).toBe("2026-12-11T00:00:00.000Z");
      expect(summaryQuery?.get("end")).toBe("2026-12-11T02:00:00.000Z");
    });

    it("adds no note when the summary counts no checks", async () => {
      mswServer.use(
        http.get(monitorUrl, () => HttpResponse.json([])),
        http.get(summaryUrl, () =>
          HttpResponse.json({
            "4509100000001001": { ...summary, totalChecks: 0 },
          }),
        ),
      );

      expect(getOutput(await callTool()).notes).toBeUndefined();
    });

    it("adds no note when the summary has no entry for the monitor", async () => {
      mswServer.use(
        http.get(monitorUrl, () => HttpResponse.json([])),
        http.get(summaryUrl, () => HttpResponse.json({})),
      );

      expect(getOutput(await callTool()).notes).toBeUndefined();
    });

    it("still returns the details when the summary request fails", async () => {
      mswServer.use(
        http.get(monitorUrl, () => HttpResponse.json([])),
        http.get(summaryUrl, () =>
          HttpResponse.json(
            { detail: "error making request" },
            { status: 400 },
          ),
        ),
      );

      const output = getOutput(await callTool());

      expect(output.checks).toEqual([]);
      expect(output.notes).toBeUndefined();
    });
  });

  it("does not ask for the summary when checks are returned", async () => {
    let summaryCalled = false;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/projects/sentry-mcp-evals/cloudflare-mcp/uptime/4509100000001001/checks/",
        () =>
          HttpResponse.json([
            {
              timestamp: "2026-12-11T00:00:00Z",
              checkStatus: "success",
              httpStatusCode: 200,
              durationMs: 120,
            },
          ]),
      ),
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/uptime-summary/",
        () => {
          summaryCalled = true;
          return HttpResponse.json({});
        },
      ),
    );

    const output = getOutput(
      await getUptimeMonitorDetails.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          projectSlug: "cloudflare-mcp",
          uptimeMonitorId: "4509100000001001",
          period: "24h",
          checkLimit: 10,
        },
        context,
      ),
    );

    expect(output.checks).toHaveLength(1);
    expect(output.notes).toBeUndefined();
    expect(summaryCalled).toBe(false);
  });
});
