import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { mswServer } from "@sentry/mcp-server-mocks";
import searchAgentNames from "./search-agent-names";
import { getServerContext } from "../../test-setup";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";

const EVENTS_URL = "https://sentry.io/api/0/organizations/test-org/events/";

type AgentRow = {
  agentName?: string | null;
  functionId?: string | null;
  spans: number;
  runs: number;
  failedRuns?: number;
  aiCalls?: number;
  conversations?: number;
  tokens?: number | null;
  cost?: number | null;
  lastSeen?: number;
};

function row({
  agentName = null,
  functionId = null,
  spans,
  runs,
  failedRuns = 0,
  aiCalls = 0,
  conversations = 0,
  tokens = null,
  cost = null,
  lastSeen = 1713805400,
}: AgentRow) {
  return {
    "gen_ai.agent.name": agentName,
    "gen_ai.function_id": functionId,
    "count()": spans,
    "count_if(`gen_ai.operation.type:agent`)": runs,
    "failure_count_if(gen_ai.operation.type,equals,agent)": failedRuns,
    "count_if(`gen_ai.operation.type:ai_client`)": aiCalls,
    "count_unique(gen_ai.conversation.id)": conversations,
    "sum_if(`gen_ai.operation.type:ai_client`,gen_ai.usage.total_tokens)":
      tokens,
    "sum_if(`gen_ai.operation.type:ai_client`,gen_ai.cost.total_tokens)": cost,
    "max(timestamp)": lastSeen,
  };
}

function mockEvents(rows: ReturnType<typeof row>[], requests: URL[] = []) {
  mswServer.use(
    http.get(EVENTS_URL, ({ request }) => {
      requests.push(new URL(request.url));
      return HttpResponse.json({ data: rows, meta: {} });
    }),
  );
  return requests;
}

type AgentNamesForTest = {
  count: number;
  truncated: boolean;
  agents: Array<{ name: string } & Record<string, unknown>>;
  notes: string[];
};

describe("search_agent_names", () => {
  it("returns per-agent stats for each agent name", async () => {
    const requests = mockEvents([
      // The agent span carries both names; its LLM calls carry only the agent name.
      row({
        agentName: "checkout-agent",
        functionId: "checkout-agent",
        spans: 40,
        runs: 40,
        failedRuns: 6,
        conversations: 31,
        lastSeen: 1713805500,
      }),
      row({
        agentName: "checkout-agent",
        spans: 120,
        runs: 0,
        aiCalls: 120,
        conversations: 33,
        tokens: 98000.0,
        cost: 1.2345678,
        lastSeen: 1713805600,
      }),
      // The Vercel AI SDK sends only gen_ai.function_id.
      row({
        functionId: "summarize",
        spans: 30,
        runs: 12,
        aiCalls: 18,
        conversations: 0,
        tokens: 4000,
        cost: 0.01,
      }),
      // An agent whose LLM calls do not carry its name.
      row({
        agentName: "router",
        spans: 9,
        runs: 9,
        failedRuns: 0,
        conversations: 9,
      }),
    ]);

    const result = await searchAgentNames.handler(
      { organizationSlug: "test-org", period: "7d", limit: 25 },
      getServerContext(),
    );

    assertStructuredOnlyResult(result);
    const request = requests[0];
    expect(request?.searchParams.get("dataset")).toBe("spans");
    expect(request?.searchParams.get("query")).toBe(
      "has:gen_ai.operation.type (has:gen_ai.agent.name OR has:gen_ai.function_id)",
    );
    expect(request?.searchParams.get("sort")).toBe("-count()");
    expect(request?.searchParams.get("per_page")).toBe("100");
    expect(request?.searchParams.get("statsPeriod")).toBe("7d");
    expect(request?.searchParams.has("project")).toBe(false);
    expect(getStructuredContent(result)).toMatchInlineSnapshot(`
      {
        "agents": [
          {
            "aiCallCount": 120,
            "conversationCount": 33,
            "errorRate": 0.15,
            "failedRunCount": 6,
            "lastSeen": 1713805600000,
            "name": "checkout-agent",
            "query": "(gen_ai.agent.name:"checkout-agent" OR gen_ai.function_id:"checkout-agent")",
            "runCount": 40,
            "totalCostUsd": 1.234568,
            "totalTokens": 98000,
          },
          {
            "aiCallCount": 18,
            "conversationCount": 0,
            "errorRate": 0,
            "failedRunCount": 0,
            "lastSeen": 1713805400000,
            "name": "summarize",
            "query": "(gen_ai.agent.name:"summarize" OR gen_ai.function_id:"summarize")",
            "runCount": 12,
            "totalCostUsd": 0.01,
            "totalTokens": 4000,
          },
          {
            "aiCallCount": 0,
            "conversationCount": 9,
            "errorRate": 0,
            "failedRunCount": 0,
            "lastSeen": 1713805400000,
            "name": "router",
            "query": "(gen_ai.agent.name:"router" OR gen_ai.function_id:"router")",
            "runCount": 9,
            "totalCostUsd": null,
            "totalTokens": null,
          },
        ],
        "count": 3,
        "notes": [
          "Tokens and cost come from LLM call spans that carry the agent name. They are null where none do, such as for \`router\`.",
          "Some agents, such as \`summarize\`, have runs but no \`gen_ai.conversation.id\`, so agent conversation search does not list their runs.",
          "Each agent's \`query\` is the search filter for its spans. Pass it as the \`query\` of search_agent_conversations to list that agent's conversations.",
        ],
        "organizationSlug": "test-org",
        "truncated": false,
      }
    `);
  });

  it("filters names by substring and says when the list was cut", async () => {
    mockEvents([
      row({ agentName: "checkout-agent", spans: 50, runs: 50 }),
      row({ agentName: "checkout-review", spans: 20, runs: 20 }),
      row({ agentName: "Checkout-Retry", spans: 10, runs: 10 }),
      row({ agentName: "search-agent", spans: 90, runs: 90 }),
    ]);

    const result = await searchAgentNames.handler(
      {
        organizationSlug: "test-org",
        period: "7d",
        name: "checkout",
        limit: 2,
      },
      getServerContext(),
    );

    const content = getStructuredContent<AgentNamesForTest>(result);
    expect(content.agents.map((agent) => agent.name)).toEqual([
      "checkout-agent",
      "checkout-review",
    ]);
    expect(content.truncated).toBe(true);
    expect(content.notes).toContain(
      "Showing 2 of 3 agent names. Raise `limit` (up to 100) or narrow with `name`.",
    );
  });

  it("says when the read stopped at the most active names", async () => {
    mockEvents(
      Array.from({ length: 100 }, (_, index) =>
        row({ agentName: `agent-${index}`, spans: 100 - index, runs: 1 }),
      ),
    );

    const result = await searchAgentNames.handler(
      { organizationSlug: "test-org", period: "24h", limit: 100 },
      getServerContext(),
    );

    const content = getStructuredContent<AgentNamesForTest>(result);
    expect(content.count).toBe(100);
    expect(content.truncated).toBe(true);
    expect(content.notes).toContain(
      "Only the 100 most active name groups in the last 24h were read, so quieter agents may be missing. Narrow `project`, `environment`, or the time window.",
    );
  });

  it("explains an empty result", async () => {
    mockEvents([]);

    const result = await searchAgentNames.handler(
      { organizationSlug: "test-org", period: "7d", limit: 25 },
      getServerContext(),
    );

    expect(getStructuredContent(result)).toEqual({
      organizationSlug: "test-org",
      count: 0,
      truncated: false,
      agents: [],
      notes: [
        "No spans in the last 7d carry an agent name (`gen_ai.agent.name` or `gen_ai.function_id`). Widen `period`, or check `project` and `environment`.",
      ],
    });
  });

  it("scopes the query to a project and environments", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/projects/test-org/backend/", () =>
        HttpResponse.json({
          id: "4509109107622913",
          slug: "backend",
          name: "backend",
        }),
      ),
    );
    const requests = mockEvents([]);

    await searchAgentNames.handler(
      {
        organizationSlug: "test-org",
        project: "backend",
        environment: ["production", "staging"],
        period: "7d",
        start: "2026-04-01T00:00:00Z",
        end: "2026-04-02T00:00:00Z",
        limit: 25,
      },
      getServerContext(),
    );

    const request = requests[0];
    expect(request?.searchParams.get("project")).toBe("4509109107622913");
    expect(request?.searchParams.get("query")).toBe(
      "has:gen_ai.operation.type (has:gen_ai.agent.name OR has:gen_ai.function_id) environment:[production,staging]",
    );
    expect(request?.searchParams.get("start")).toBe("2026-04-01T00:00:00Z");
    expect(request?.searchParams.has("statsPeriod")).toBe(false);
  });

  it("counts tokens and cost only from LLM call spans", async () => {
    // Agent spans carry rollups of their children's usage, so summing usage
    // over every span would count each LLM call twice.
    const requests = mockEvents([]);

    await searchAgentNames.handler(
      { organizationSlug: "test-org", period: "7d", limit: 25 },
      getServerContext(),
    );

    const usageFields = (
      requests[0]?.searchParams.getAll("field") ?? []
    ).filter(
      (field) =>
        field.includes("gen_ai.usage.") || field.includes("gen_ai.cost."),
    );
    expect(usageFields).toEqual([
      "sum_if(`gen_ai.operation.type:ai_client`,gen_ai.usage.total_tokens)",
      "sum_if(`gen_ai.operation.type:ai_client`,gen_ai.cost.total_tokens)",
    ]);
  });

  it("rejects a partial absolute time range", async () => {
    await expect(
      searchAgentNames.handler(
        {
          organizationSlug: "test-org",
          period: "7d",
          start: "2026-04-01T00:00:00Z",
          limit: 25,
        },
        getServerContext(),
      ),
    ).rejects.toThrow("`start` and `end` must be provided together.");
  });
});
