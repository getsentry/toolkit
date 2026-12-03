import { describe, it, expect, vi, beforeEach } from "vitest";
import { http, HttpResponse } from "msw";
import { mswServer } from "@sentry/mcp-server-mocks";
import searchIssueEvents from "./search-issue-events";
import { APICallError, generateText } from "ai";
import { UserInputError } from "../../errors";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import {
  type SearchIssueEventsStructuredContent,
  searchIssueEventsOutputSchema,
} from "../support/search-issue-events/results";
import type { ServerContext } from "../../types";

const sc = (result: unknown) =>
  getStructuredContent<SearchIssueEventsStructuredContent>(result);
const text = (result: unknown) => JSON.stringify(sc(result));

// Shape returned by GET /organizations/:org/issues/:id/events/
// (SimpleEventSerializer in getsentry/sentry).
const simpleEvent = {
  id: "7ca573c0f4814912aaa9bdc77d1a7d51",
  "event.type": "error",
  groupID: "6507376925",
  eventID: "7ca573c0f4814912aaa9bdc77d1a7d51",
  projectID: "4509062593708032",
  message: "Test Error",
  title: "Error: Test Error",
  location: "src/index.ts",
  culprit: "handler(src/index)",
  user: {
    id: "3c7631c0121d40e79e2f992ff5cf7671",
    email: null,
    username: null,
    ip_address: "203.0.113.7",
    name: null,
    geo: { country_code: "US", city: "San Francisco", region: "California" },
    data: { internalNote: "secret" },
  },
  tags: [
    { key: "environment", value: "production" },
    { key: "level", value: "error" },
    { key: "release", value: "v1.0" },
    {
      key: "user",
      value: "id:3c7631c0121d40e79e2f992ff5cf7671",
      query: "user.id:3c7631c0121d40e79e2f992ff5cf7671",
    },
  ],
  platform: "javascript",
  dateCreated: "2025-01-15T10:00:00Z",
  crashFile: null,
  metadata: { type: "Error", value: "Test Error", filename: "src/index.ts" },
};

// Mock the AI SDK
vi.mock("@ai-sdk/openai", () => {
  const mockModel = vi.fn(() => "mocked-model");
  return {
    openai: mockModel,
    createOpenAI: vi.fn(() => mockModel),
  };
});

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: vi.fn(),
    tool: vi.fn(() => ({ execute: vi.fn() })),
    Output: { object: vi.fn(() => ({})) },
  };
});

describe("search_issue_events", () => {
  const mockGenerateText = vi.mocked(generateText);
  const mockContext: ServerContext = {
    accessToken: "test-token",
    userId: "user-123",
    clientId: "client-123",
    grantedSkills: new Set(),
    constraints: {},
    sentryHost: "sentry.io",
  };

  // Helper to create AI agent response
  const mockAIResponse = (
    query = "",
    fields?: string[],
    sort = "-timestamp",
    timeRange?: { statsPeriod: string } | { start: string; end: string } | null,
    errorMessage?: string,
  ) => {
    const defaultFields = [
      "id",
      "timestamp",
      "title",
      "message",
      "level",
      "environment",
      "release",
    ];

    const output = errorMessage
      ? { error: errorMessage }
      : {
          query,
          fields: fields || defaultFields,
          sort,
          timeRange: timeRange ?? null,
          explanation: "Test query translation",
        };

    return {
      text: JSON.stringify(output),
      experimental_output: output,
      finishReason: "stop" as const,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      warnings: [] as const,
      experimental_providerMetadata: {
        openai: {
          reasoningTokens: 0,
          cachedPromptTokens: 0,
        },
      },
    } as any;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env["OPENAI_API_KEY"] = "test-key";
    process.env["OPENROUTER_API_KEY"] = "";
    mockGenerateText.mockResolvedValue(mockAIResponse());
  });

  it("should search events within a specific issue with issueId", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("", ["id", "timestamp", "title"], "-timestamp"),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          // Endpoint is already scoped to the issue, no issue: in query needed
          const query = url.searchParams.get("query");
          // Query param can be null or empty string when no filters
          expect(query === null || query === "").toBe(true);
          // Return array directly, not wrapped in {data: [...]}
          return HttpResponse.json([simpleEvent]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "from last hour",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    assertStructuredOnlyResult(result);
    expect(sc(result)).toMatchInlineSnapshot(`
      {
        "events": [
          {
            "culprit": "handler(src/index)",
            "dateCreated": "2025-01-15T10:00:00Z",
            "eventType": "error",
            "id": "7ca573c0f4814912aaa9bdc77d1a7d51",
            "location": "src/index.ts",
            "message": "Test Error",
            "platform": "javascript",
            "tags": [
              {
                "key": "environment",
                "value": "production",
              },
              {
                "key": "level",
                "value": "error",
              },
              {
                "key": "release",
                "value": "v1.0",
              },
              {
                "key": "user",
                "value": "id:3c7631c0121d40e79e2f992ff5cf7671",
              },
            ],
            "title": "Error: Test Error",
            "url": "https://test-org.sentry.io/issues/MCP-41/events/7ca573c0f4814912aaa9bdc77d1a7d51/",
            "user": {
              "email": null,
              "geo": {
                "city": "San Francisco",
                "countryCode": "US",
                "region": "California",
              },
              "id": "3c7631c0121d40e79e2f992ff5cf7671",
              "ipAddress": "203.0.113.7",
              "name": null,
              "username": null,
            },
          },
        ],
        "executedSearch": {
          "issueId": "MCP-41",
          "query": "",
          "timeRange": {
            "end": null,
            "start": null,
            "statsPeriod": "14d",
          },
        },
        "explanation": null,
        "issueUrl": "https://test-org.sentry.io/issues/MCP-41",
        "notes": [],
        "presentationHint": "Useful details to surface include severity, event IDs, and links. Please tell the user this dashboard link is available if they want to open the results in Sentry.",
        "query": "Events in issue MCP-41: from last hour",
        "suggestedActions": [
          {
            "arguments": {
              "url": "https://test-org.sentry.io/issues/MCP-41/events/7ca573c0f4814912aaa9bdc77d1a7d51/",
            },
            "reason": "Inspect the newest matching event in full.",
            "toolName": "get_sentry_resource",
            "type": "tool_call",
          },
        ],
        "url": "https://test-org.sentry.io/explore/discover/homepage/?dataset=errors&queryDataset=error-events&query=issue%3AMCP-41&field=id&field=timestamp&field=title&sort=-timestamp&statsPeriod=14d&yAxis=count%28%29",
      }
    `);

    // Passthrough-only fields never reach the model.
    const serialized = text(result);
    for (const leaked of [
      "groupID",
      "projectID",
      "crashFile",
      "metadata",
      "internalNote",
      '"query":"user.id',
    ]) {
      expect(serialized).not.toContain(leaked);
    }
    // The user data Sentry stored, including the IP, comes through.
    expect(sc(result).events[0]?.user?.ipAddress).toBe("203.0.113.7");
  });

  it("maps event ID direct hits, which use the full event serializer", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/*/events/", () =>
        HttpResponse.json([
          {
            id: "7ca573c0f4814912aaa9bdc77d1a7d51",
            eventID: "7ca573c0f4814912aaa9bdc77d1a7d51",
            type: "error",
            title: "Error: Test Error",
            message: "",
            platform: "javascript",
            dateCreated: "2025-01-15T10:00:00Z",
            user: null,
            tags: [{ key: "level", value: "error" }],
            entries: [{ type: "exception", data: { values: [] } }],
            contexts: { os: { name: "Linux" } },
            sdk: { name: "sentry.javascript.node" },
          },
        ]),
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "7ca573c0f4814912aaa9bdc77d1a7d51",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    assertStructuredOnlyResult(result);
    const payload = searchIssueEventsOutputSchema.parse(sc(result));
    expect(payload.events[0]).toMatchObject({
      eventType: "error",
      message: null,
      user: null,
      tags: [{ key: "level", value: "error" }],
    });
    const serialized = text(result);
    for (const leaked of ["entries", "contexts", "sentry.javascript.node"]) {
      expect(serialized).not.toContain(leaked);
    }
  });

  it("falls back to the original query when the AI provider is unavailable", async () => {
    mockGenerateText.mockRejectedValue(
      new APICallError({
        message: "AI provider unavailable",
        url: "https://openrouter.ai/api/v1/chat/completions",
        requestBodyValues: {},
        statusCode: 503,
        isRetryable: true,
      }),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("query")).toBe("environment:production");
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "environment:production",
        sort: "-timestamp",
        period: "7d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(sc(result).notes).toContain(
      "No results found. Try being more specific or using different terms in your search.",
    );
    expect(sc(result).events).toEqual([]);
  });

  it("defaults empty-string sort during provider fallback", async () => {
    mockGenerateText.mockRejectedValue(
      new APICallError({
        message: "AI provider unavailable",
        url: "https://openrouter.ai/api/v1/chat/completions",
        requestBodyValues: {},
        statusCode: 503,
        isRetryable: true,
      }),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("query")).toBe("environment:production");
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "environment:production",
        sort: "",
        period: "7d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(sc(result).notes).toContain(
      "No results found. Try being more specific or using different terms in your search.",
    );
    expect(sc(result).events).toEqual([]);
    expect(sc(result).url).toContain("sort=-timestamp");
  });

  it("notes that a non-default sort only applies to the Sentry link", async () => {
    mockGenerateText.mockRejectedValue(
      new APICallError({
        message: "AI provider unavailable",
        url: "https://openrouter.ai/api/v1/chat/completions",
        requestBodyValues: {},
        statusCode: 503,
        isRetryable: true,
      }),
    );

    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/*/events/", () =>
        HttpResponse.json([simpleEvent]),
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "",
        sort: "timestamp",
        period: "7d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(sc(result).notes).toEqual([
      "Results are newest first; the requested sort only applies to the Sentry link.",
    ]);
    expect(sc(result).url).toContain("sort=timestamp");
  });

  it("should include user geo details in formatted event output", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("", ["id", "timestamp", "title", "user"], "-timestamp"),
    );

    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/*/events/", () =>
        HttpResponse.json([
          {
            id: "event1",
            timestamp: "2025-01-15T10:00:00Z",
            title: "Geo-tagged Error",
            user: {
              id: "3c7631c0121d40e79e2f992ff5cf7671",
              geo: {
                country_code: "US",
                region: "United States",
              },
            },
          },
        ]),
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "events with user details",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(sc(result).events[0]?.user).toEqual({
      id: "3c7631c0121d40e79e2f992ff5cf7671",
      email: null,
      username: null,
      name: null,
      ipAddress: null,
      geo: { countryCode: "US", city: null, region: "United States" },
    });
  });

  it("nulls users and geo that carry no values", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/*/events/", () =>
        HttpResponse.json([
          {
            ...simpleEvent,
            id: "event-empty-user",
            eventID: "event-empty-user",
            user: { id: "", email: null, geo: { country_code: "" } },
          },
          {
            ...simpleEvent,
            id: "event-empty-geo",
            eventID: "event-empty-geo",
            user: { id: "user-1", geo: { country_code: null, city: "" } },
          },
        ]),
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    const [emptyUser, emptyGeo] = sc(result).events;
    expect(emptyUser?.user).toBeNull();
    expect(emptyGeo?.user).toEqual({
      id: "user-1",
      email: null,
      username: null,
      name: null,
      ipAddress: null,
      geo: null,
    });
  });

  it("should render geo-only users without duplicating raw user JSON", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("", ["id", "timestamp", "title", "user"], "-timestamp"),
    );

    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/*/events/", () =>
        HttpResponse.json([
          {
            id: "event1",
            timestamp: "2025-01-15T10:00:00Z",
            title: "Geo-only User Error",
            user: {
              geo: {
                country_code: "US",
                region: "United States",
              },
            },
          },
        ]),
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "events with geo-only users",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(sc(result).events[0]?.user).toEqual({
      id: null,
      email: null,
      username: null,
      name: null,
      ipAddress: null,
      geo: { countryCode: "US", city: null, region: "United States" },
    });
  });

  it("should parse issueUrl and extract organization and issue ID", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse());

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          // Endpoint is scoped to issue, query param can be null or empty
          const query = url.searchParams.get("query");
          expect(query === null || query === "").toBe(true);
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: null,
        issueUrl: "https://sentry.io/organizations/my-org/issues/123/",
        query: "all events",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(sc(result).query).toContain("Events in issue 123");
  });

  it("rejects issues outside the active project constraint", async () => {
    await expect(
      searchIssueEvents.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          issueId: "CLOUDFLARE-MCP-41",
          query: "from last hour",
          projectSlug: null,
          regionUrl: null,
          limit: 50,
          includeExplanation: false,
        },
        {
          ...mockContext,
          constraints: {
            projectSlug: "frontend",
          },
        },
      ),
    ).rejects.toThrow(
      'Issue is outside the active project constraint. Expected project "frontend".',
    );
  });

  it("should pass user filters to the query parameter", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse(
        "environment:production release:v1.0",
        ["id", "timestamp", "environment", "release"],
        "-timestamp",
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          const query = url.searchParams.get("query");
          // Endpoint is scoped to issue, so only user filters in query
          expect(query).toBe("environment:production release:v1.0");
          return HttpResponse.json([]);
        },
      ),
    );

    await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "production with release v1.0",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );
  });

  it("runs a query written in Sentry syntax as written, without the agent", async () => {
    // Regression: the agent dropped custom tags missing from the issue's tag
    // list and renamed others, so the search silently broadened.
    mockGenerateText.mockResolvedValue(
      mockAIResponse("environment:production device:T-100"),
    );

    const queries: Array<string | null> = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          queries.push(new URL(request.url).searchParams.get("query"));
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "environment:production store:853 terminal_id:T-100",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(queries).toEqual([
      "environment:production store:853 terminal_id:T-100",
    ]);
    expect(sc(result).executedSearch.query).toBe(
      "environment:production store:853 terminal_id:T-100",
    );
  });

  it("runs a mixed query as written when the agent dropped or renamed an explicit filter", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("environment:production device:T-100"),
    );

    const queries: Array<string | null> = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          queries.push(new URL(request.url).searchParams.get("query"));
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "production events with store:853 terminal_id:T-100",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(queries).toEqual([
      "production events with store:853 terminal_id:T-100",
    ]);
    expect(sc(result).notes).toContain(
      "**Note:** Ran `production events with store:853 terminal_id:T-100` as written. Translating its natural-language words gave `environment:production device:T-100`, which dropped or changed `store:853`, `terminal_id:T-100`, so it did not run. Unquoted words are matched as text; to search by them, write them as `key:value` filters next to the filters you wrote.",
    );
  });

  it("repairs a query written in Sentry syntax only after Sentry rejects it", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("environment:production store:853"),
    );

    const queries: Array<string | null> = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const query = new URL(request.url).searchParams.get("query");
          queries.push(query);
          if (query?.includes("environment:[production")) {
            return HttpResponse.json(
              { detail: "Invalid query: unterminated list" },
              { status: 400 },
            );
          }
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "environment:[production store:853",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(queries).toEqual([
      "environment:[production store:853",
      "environment:production store:853",
    ]);
    expect(sc(result).notes[0]).toMatch(
      /^\*\*Note:\*\* Sentry rejected `environment:\[production store:853` \(.*unterminated list.*\), so the query was repaired\. Ran `environment:production store:853`/,
    );
  });

  it("takes the time range from timestamp filters in a query run as written", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-13T19:00:00.000Z"));

    let requestUrl: URL | undefined;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          requestUrl = new URL(request.url);
          return HttpResponse.json([]);
        },
      ),
    );

    try {
      await searchIssueEvents.handler(
        {
          organizationSlug: "test-org",
          issueId: "MCP-41",
          query: "environment:production timestamp:>=2026-10-01T00:00:00Z",
          sort: "-timestamp",
          projectSlug: null,
          regionUrl: null,
          limit: 50,
          includeExplanation: false,
        },
        mockContext,
      );
    } finally {
      vi.useRealTimers();
    }

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(requestUrl?.searchParams.get("query")).toBe(
      "environment:production timestamp:>=2026-10-01T00:00:00Z",
    );
    expect(requestUrl?.searchParams.get("start")).toBe(
      "2026-10-01T00:00:00.000Z",
    );
    expect(requestUrl?.searchParams.get("end")).toBe(
      "2026-11-13T19:00:00.000Z",
    );
    expect(requestUrl?.searchParams.get("statsPeriod")).toBeNull();
  });

  it("keeps the timestamp bounds when a repair returns no time range", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-13T19:00:00.000Z"));
    mockGenerateText.mockResolvedValue(
      mockAIResponse("environment:production timestamp:>=2026-10-01T00:00:00Z"),
    );

    const requests: URL[] = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          requests.push(url);
          if (url.searchParams.get("query")?.includes("[production")) {
            return HttpResponse.json(
              { detail: "Invalid query: unterminated list" },
              { status: 400 },
            );
          }
          return HttpResponse.json([]);
        },
      ),
    );

    try {
      await searchIssueEvents.handler(
        {
          organizationSlug: "test-org",
          issueId: "MCP-41",
          query: "environment:[production timestamp:>=2026-10-01T00:00:00Z",
          sort: "-timestamp",
          projectSlug: null,
          regionUrl: null,
          limit: 50,
          includeExplanation: false,
        },
        mockContext,
      );
    } finally {
      vi.useRealTimers();
    }

    expect(requests).toHaveLength(2);
    const repaired = requests[1]!.searchParams;
    expect(repaired.get("query")).toBe(
      "environment:production timestamp:>=2026-10-01T00:00:00Z",
    );
    expect(repaired.get("start")).toBe("2026-10-01T00:00:00.000Z");
    expect(repaired.get("statsPeriod")).toBeNull();
  });

  it("should handle time range with period", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("", ["id", "timestamp", "title"], "-timestamp", {
        statsPeriod: "1h",
      }),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("statsPeriod")).toBe("1h");
          return HttpResponse.json([]);
        },
      ),
    );

    await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "from last hour",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );
  });

  it("should handle absolute time range", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("", ["id", "timestamp", "title"], "-timestamp", {
        start: "2025-01-15T00:00:00Z",
        end: "2025-01-16T00:00:00Z",
      }),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("start")).toBe("2025-01-15T00:00:00Z");
          expect(url.searchParams.get("end")).toBe("2025-01-16T00:00:00Z");
          return HttpResponse.json([]);
        },
      ),
    );

    await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "from Jan 15 2025",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );
  });

  it("should use default 14d time window when no timeRange specified", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("", ["id", "timestamp"], "-timestamp", null),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("statsPeriod")).toBe("14d");
          return HttpResponse.json([]);
        },
      ),
    );

    await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "all events",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );
  });

  it("runs open-ended 'since' ranges until now", async () => {
    // Regression: "since <timestamp>" and timestamp:>= queries have no end.
    // The agent schema required both start and end, so these requests
    // failed with "The AI was unable to process your query".
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-13T19:00:00.000Z"));

    const output = {
      query: "",
      fields: ["id", "timestamp", "title"],
      sort: "-timestamp",
      timeRange: { start: "2026-11-12T06:39:00Z" },
      explanation: "",
    };
    mockGenerateText.mockResolvedValue({
      ...mockAIResponse(),
      text: JSON.stringify(output),
      experimental_output: output,
    });

    let requestUrl: URL | undefined;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          requestUrl = new URL(request.url);
          return HttpResponse.json([]);
        },
      ),
    );

    try {
      await searchIssueEvents.handler(
        {
          organizationSlug: "test-org",
          issueId: "MCP-41",
          query: "since 2026-11-12T06:39:00Z",
          sort: "-timestamp",
          projectSlug: null,
          regionUrl: null,
          limit: 50,
          includeExplanation: false,
        },
        mockContext,
      );
    } finally {
      vi.useRealTimers();
    }

    expect(requestUrl?.searchParams.get("start")).toBe("2026-11-12T06:39:00Z");
    expect(requestUrl?.searchParams.get("end")).toBe(
      "2026-11-13T19:00:00.000Z",
    );
    expect(requestUrl?.searchParams.get("statsPeriod")).toBeNull();
  });

  it("uses the default 14d window when the agent omits timeRange", async () => {
    const output = {
      query: "",
      fields: ["id", "timestamp"],
      sort: "-timestamp",
    };
    mockGenerateText.mockResolvedValue({
      ...mockAIResponse(),
      text: JSON.stringify(output),
      experimental_output: output,
    });

    let requestUrl: URL | undefined;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          requestUrl = new URL(request.url);
          return HttpResponse.json([]);
        },
      ),
    );

    await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "all events",
        sort: "-timestamp",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(requestUrl?.searchParams.get("statsPeriod")).toBe("14d");
  });

  it("should validate sort field is included in fields array", async () => {
    // Agent returns sort field not in fields array (validation should fail)
    mockGenerateText.mockResolvedValue(
      mockAIResponse("", ["id", "title"], "-timestamp"), // timestamp not in fields!
    );

    await expect(
      searchIssueEvents.handler(
        {
          organizationSlug: "test-org",
          issueId: "MCP-41",
          query: "test query",
          sort: "-timestamp",
          period: "14d",
          projectSlug: null,
          regionUrl: null,
          limit: 50,
          includeExplanation: false,
        },
        mockContext,
      ),
    ).rejects.toThrow();
  });

  it("should handle empty results", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse());

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        () => {
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "from last hour",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    expect(sc(result).notes).toContain(
      "No results found. Try being more specific or using different terms in your search.",
    );
    expect(sc(result).events).toEqual([]);
  });

  it("should throw error when neither issueId nor issueUrl provided", async () => {
    await expect(
      searchIssueEvents.handler(
        {
          organizationSlug: "test-org",
          query: "test",
          sort: "-timestamp",
          period: "14d",
          projectSlug: null,
          regionUrl: null,
          limit: 50,
          includeExplanation: false,
        },
        mockContext,
      ),
    ).rejects.toThrow(UserInputError);
  });

  it("should throw error when issueId provided without organizationSlug", async () => {
    await expect(
      searchIssueEvents.handler(
        {
          organizationSlug: null,
          issueId: "MCP-41",
          query: "test",
          sort: "-timestamp",
          period: "14d",
          projectSlug: null,
          regionUrl: null,
          limit: 50,
          includeExplanation: false,
        },
        mockContext,
      ),
    ).rejects.toThrow(UserInputError);
  });

  it("should throw error for invalid issueUrl format", async () => {
    await expect(
      searchIssueEvents.handler(
        {
          organizationSlug: null,
          issueUrl: "https://invalid-url.com",
          query: "test",
          sort: "-timestamp",
          period: "14d",
          projectSlug: null,
          regionUrl: null,
          limit: 50,
          includeExplanation: false,
        },
        mockContext,
      ),
    ).rejects.toThrow(UserInputError);
  });

  it("should pass through agent query without modification", async () => {
    // Test that the query from the agent is passed directly to the API
    mockGenerateText.mockResolvedValue(
      mockAIResponse(
        "environment:production",
        ["id", "timestamp", "environment"],
        "-timestamp",
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          const query = url.searchParams.get("query");
          // No issue: prefix needed - endpoint handles it
          expect(query).toBe("environment:production");
          return HttpResponse.json([]);
        },
      ),
    );

    await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "production events",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );
  });

  it("should respect custom limit parameter", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse());

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("per_page")).toBe("25");
          return HttpResponse.json([]);
        },
      ),
    );

    await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "test",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 25,
        includeExplanation: false,
      },
      mockContext,
    );
  });

  it("should include explanation when requested", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse(
        "environment:production",
        ["id", "timestamp"],
        "-timestamp",
        null,
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        () => {
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "production events",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: true,
      },
      mockContext,
    );

    expect(sc(result).explanation).toBe("Test query translation");
  });

  it("should parse alternative issueUrl format (subdomain)", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse());

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          // Endpoint is scoped to issue, query param can be null or empty
          const query = url.searchParams.get("query");
          expect(query === null || query === "").toBe(true);
          return HttpResponse.json([]);
        },
      ),
    );

    await searchIssueEvents.handler(
      {
        organizationSlug: null,
        issueUrl: "https://my-org.sentry.io/issues/456/",
        query: "test",
        sort: "-timestamp",
        period: "14d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );
  });

  it("should search events with direct query syntax (no agent)", async () => {
    process.env["OPENAI_API_KEY"] = "";
    process.env["ANTHROPIC_API_KEY"] = "";
    process.env["OPENROUTER_API_KEY"] = "";

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/*/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("query")).toBe("environment:production");
          expect(url.searchParams.get("statsPeriod")).toBe("7d");
          return HttpResponse.json([
            {
              id: "event1",
              timestamp: "2025-01-15T10:00:00Z",
              title: "Test Error",
              message: "Something went wrong",
              level: "error",
              environment: "production",
              release: "v1.0",
              "user.display": "alice",
              trace: "abc123",
              url: "/api/endpoint",
            },
          ]);
        },
      ),
    );

    const result = await searchIssueEvents.handler(
      {
        organizationSlug: "test-org",
        issueId: "MCP-41",
        query: "environment:production",
        sort: "-timestamp",
        period: "7d",
        projectSlug: null,
        regionUrl: null,
        limit: 50,
        includeExplanation: false,
      },
      mockContext,
    );

    // Should NOT have called the AI agent
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(sc(result).query).toContain("Events in issue MCP-41");
    expect(sc(result).events[0]?.title).toBe("Test Error");
  });
});
