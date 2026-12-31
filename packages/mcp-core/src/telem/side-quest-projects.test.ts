import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  getCurrentScope,
  type Metric,
  setAsyncContextStrategy,
  setCurrentClient,
  type StreamedSpanJSON,
} from "@sentry/core";
import { ServerRuntimeClient } from "@sentry/core/server";
import {
  eventFixture,
  issueFixture,
  mswServer,
} from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { buildServer } from "../server";
import { getServerContext } from "../test-setup";
import { setAsyncLocalStorageStrategy } from "../test-utils/async-context";
import { createMemoryTipHistory } from "../test-utils/tip-history";
import type { ServerContext } from "../types";

// Analytics query these span attributes and counters by name; see
// docs/operations/monitoring.md. The tests call the tools as a client does and
// read what the server sends to Sentry, so they hold however quests are built.

const API = "https://sentry.io/api/0";
const ISSUE_PROJECT_ID = String(issueFixture.project.id);
/** Stands for a counter sent without a project, unlike one never sent. */
const NO_PROJECT = "no project";

const beforeSendSpan = vi.fn((span: StreamedSpanJSON) => span);
const beforeSendMetric = vi.fn((metric: Metric) => metric);
let sentry: ServerRuntimeClient;

beforeAll(() => {
  setAsyncLocalStorageStrategy();
  sentry = new ServerRuntimeClient({
    dsn: "https://public@example.com/1",
    integrations: [],
    stackParser: () => [],
    tracesSampleRate: 1,
    transport: () => ({
      send: async () => ({ statusCode: 200 }),
      flush: async () => true,
    }),
    beforeSendSpan,
    beforeSendMetric,
  });
  setCurrentClient(sentry);
  sentry.init();
});

afterEach(() => {
  mswServer.resetHandlers();
  vi.clearAllMocks();
});

afterAll(async () => {
  await sentry.close();
  getCurrentScope().setClient(undefined);
  setAsyncContextStrategy(undefined);
});

/**
 * Calls a tool and returns the projects it recorded for each side quest, on
 * its span and on the counters.
 */
async function recordedProjects(
  name: string,
  args: Record<string, unknown>,
  context: Partial<ServerContext> = {},
) {
  const server = buildServer({
    context: getServerContext({
      grantedAccess: new Set(["inspect"]),
      ...context,
    }),
  });
  const client = new Client({ name: "telemetry-test", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).not.toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
  await sentry.flush();

  const span: Record<string, unknown> = {};
  for (const [{ attributes }] of beforeSendSpan.mock.calls) {
    for (const [key, value] of Object.entries(attributes)) {
      const id = /^app\.side_quest\.(\w+)\.project_ids$/.exec(key)?.[1];
      if (id) {
        span[id] = value;
      }
    }
  }
  const counters: Record<string, unknown> = {};
  for (const [{ name: metric, attributes = {} }] of beforeSendMetric.mock
    .calls) {
    if (metric.startsWith("app.side_quest.")) {
      counters[String(attributes["side_quest.id"])] =
        attributes["side_quest.project_ids"] ?? NO_PROJECT;
    }
  }
  return { span, counters };
}

function mockIssueEvent(event: Record<string, unknown>) {
  mswServer.use(
    http.get(
      `${API}/organizations/sentry-mcp-evals/issues/CLOUDFLARE-MCP-41/`,
      () =>
        HttpResponse.json({
          ...issueFixture,
          project: { ...issueFixture.project, platform: "javascript-react" },
        }),
    ),
    http.get(
      `${API}/organizations/sentry-mcp-evals/issues/:issueId/events/:eventId/`,
      () =>
        HttpResponse.json({
          ...eventFixture,
          type: "error",
          platform: "javascript",
          contexts: { browser: { name: "Chrome", type: "browser" } },
          sdk: { name: "sentry.javascript.react", version: "10.0.0" },
          errors: [],
          ...event,
        }),
    ),
  );
}

function exceptionEvent(type: string, value: string) {
  return {
    title: `${type}: ${value}`,
    entries: [{ type: "exception", data: { values: [{ type, value }] } }],
  };
}

const issueArgs = {
  organizationSlug: "sentry-mcp-evals",
  issueId: "CLOUDFLARE-MCP-41",
};

describe("side quests with only a tip", () => {
  // They have no held-out half to compare, and a project tag on a counter adds
  // one series per project, so the counters must leave the project out.
  it("records an issue's project on the span and not on the counters", async () => {
    // The fixture's event has a source map error and a user with only an IP.
    const { span, counters } = await recordedProjects(
      "get_issue_details",
      issueArgs,
    );

    expect(span).toMatchObject({
      js_source_maps: ISSUE_PROJECT_ID,
      missing_user_identity: ISSUE_PROJECT_ID,
    });
    expect(counters).toMatchObject({
      js_source_maps: NO_PROJECT,
      missing_user_identity: NO_PROJECT,
    });
  });

  it("records the project of an event with no stack trace", async () => {
    mockIssueEvent(
      exceptionEvent(
        "UnhandledRejection",
        "Non-Error promise rejection captured with value: undefined",
      ),
    );
    const { span, counters } = await recordedProjects(
      "get_issue_details",
      issueArgs,
    );

    expect(span).toMatchObject({ missing_stack_trace: ISSUE_PROJECT_ID });
    expect(counters).toMatchObject({ missing_stack_trace: NO_PROJECT });
  });

  it.each([
    ["search_logs", "logs_not_stored", "nothing arrived", []],
    ["search_traces", "spans_not_stored", "nothing arrived", []],
    ["search_logs", "logs_not_stored", "it was dropped", ["rate_limited"]],
    ["search_traces", "spans_not_stored", "it was dropped", ["rate_limited"]],
  ])(
    "records the project %s looked in for %s when %s",
    async (tool, quest, _, outcomes) => {
      mswServer.use(
        http.get(`${API}/projects/test-org/app/`, () =>
          HttpResponse.json({
            id: "4505",
            slug: "app",
            name: "app",
            platform: "node-express",
            hasLogs: true,
            firstTransactionEvent: true,
          }),
        ),
        http.get(`${API}/organizations/test-org/events/validate/`, () =>
          HttpResponse.json({
            valid: true,
            projects: [],
            dataset: [],
            environment: [],
            field: [],
            query: { valid: true, error: null, fields: [] },
            orderby: [],
          }),
        ),
        http.get(`${API}/organizations/test-org/events/`, () =>
          HttpResponse.json({ data: [] }),
        ),
        http.get(`${API}/organizations/test-org/stats_v2/`, () =>
          HttpResponse.json({
            start: "2026-01-01T00:00:00Z",
            end: "2026-01-02T00:00:00Z",
            groups: outcomes.map((outcome) => ({
              by: { outcome, reason: "usage_exceeded" },
              totals: { "sum(quantity)": 9 },
            })),
          }),
        ),
      );
      const { span, counters } = await recordedProjects(tool, {
        organizationSlug: "test-org",
        projectSlug: "app",
        query: "severity:error",
        period: "6h",
      });

      expect(span).toMatchObject({ [quest]: "4505" });
      expect(counters).toMatchObject({ [quest]: NO_PROJECT });
    },
  );
});

describe("side quests in an experiment", () => {
  it("keeps the project on the counters, to compare both halves", async () => {
    mockIssueEvent(exceptionEvent("TypeError", "Failed to fetch"));
    mswServer.use(
      http.get(`${API}/projects/sentry-mcp-evals/${ISSUE_PROJECT_ID}/`, () =>
        HttpResponse.json({
          id: ISSUE_PROJECT_ID,
          slug: "web",
          name: "web",
          platform: "javascript-react",
          firstTransactionEvent: false,
        }),
      ),
    );
    const { span, counters } = await recordedProjects(
      "get_issue_details",
      issueArgs,
      { tipHistory: createMemoryTipHistory().history },
    );

    expect(span).toMatchObject({
      network_error_spans_never_sent: ISSUE_PROJECT_ID,
    });
    expect(counters).toMatchObject({
      network_error_spans_never_sent: ISSUE_PROJECT_ID,
    });
  });
});
