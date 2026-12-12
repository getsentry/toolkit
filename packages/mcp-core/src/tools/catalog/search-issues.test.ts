import { issueFixture, mswServer } from "@sentry/mcp-server-mocks";
import { APICallError, generateText, RetryError } from "ai";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import searchIssues from "./search-issues";
import { prepareToolParams } from "../catalog-runtime/availability";
import {
  type SearchIssuesStructuredContent,
  searchIssuesOutputSchema,
} from "../support/search-issues/results";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import type { ServerContext } from "../../types";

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

const EMPTY_NOTE =
  "No issues found matching your search criteria. Try adjusting your search criteria or time range.";

async function runSearch(...args: Parameters<typeof searchIssues.handler>) {
  const result = await searchIssues.handler(...args);
  assertStructuredOnlyResult(result);
  const structuredContent =
    getStructuredContent<SearchIssuesStructuredContent>(result);
  expect(searchIssuesOutputSchema.parse(structuredContent)).toEqual(
    structuredContent,
  );
  return structuredContent;
}

describe("search_issues", () => {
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
    sort: "date" | "freq" | "new" | "user" | "recommended" | null = "date",
    errorMessage?: string,
  ) => {
    const output = errorMessage
      ? { error: errorMessage }
      : {
          query,
          sort,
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

  it.each([null, "https://tenant.my.sentry.io"])(
    "returns tenant issue and search links with regionUrl %s",
    async (regionUrl) => {
      mockGenerateText.mockResolvedValue(
        mockAIResponse("is:unresolved", "date"),
      );
      const requests: string[] = [];
      mswServer.use(
        http.get("*/api/0/organizations/product-org/issues/", ({ request }) => {
          requests.push(request.url);
          return HttpResponse.json([{ ...issueFixture, shortId: "WEB-123" }]);
        }),
      );

      const result = await runSearch(
        {
          organizationSlug: "product-org",
          query: "is:unresolved",
          sort: "date",
          projectSlugOrId: "123",
          regionUrl,
          limit: 1,
          period: "24h",
        },
        { ...mockContext, sentryHost: "tenant.my.sentry.io" },
      );

      expect(requests).toEqual([
        "https://tenant.my.sentry.io/api/0/organizations/product-org/issues/?collapse=unhandled&collapse=lifetime&collapse=filtered&limit=1&project=123&query=is%3Aunresolved&sort=date&statsPeriod=24h",
      ]);
      expect(result.url).toBe(
        "https://tenant.my.sentry.io/organizations/product-org/issues/?project=123&query=is%3Aunresolved",
      );
      expect(result.issues[0]?.url).toBe(
        "https://tenant.my.sentry.io/organizations/product-org/issues/WEB-123",
      );
      expect(JSON.stringify(result)).not.toContain(
        "https://product-org.sentry.io",
      );
    },
  );

  it("accepts a 1h period", () => {
    expect(searchIssues.inputSchema.period.parse("1h")).toBe("1h");
  });

  it("runs the query as written", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse("is:unresolved", "date"));

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          const query = url.searchParams.get("query");
          expect(query).toBe("is:unresolved");
          return HttpResponse.json([
            {
              id: "123",
              shortId: "PROJ-123",
              title: "Test Error",
              status: "unresolved",
              count: "100",
              userCount: 50,
              firstSeen: "2025-01-15T10:00:00Z",
              lastSeen: "2025-01-15T12:00:00Z",
              permalink: "https://sentry.io/issues/123/",
              project: {
                id: "456",
                slug: "test-project",
                name: "Test Project",
              },
              culprit: "test.function",
            },
          ]);
        },
      ),
    );

    const result = await runSearch(
      {
        organizationSlug: "test-org",
        query: "is:unresolved",
        sort: "date",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );

    expect(JSON.stringify(result)).not.toContain("permalink");
    expect(result).toMatchInlineSnapshot(`
      {
        "executedSearch": {
          "period": "30d",
          "projectSlugOrId": null,
          "query": "is:unresolved",
          "sort": "date",
        },
        "issues": [
          {
            "assignedTo": null,
            "assigneeEmail": null,
            "culprit": "test.function",
            "firstSeen": "2025-01-15T10:00:00Z",
            "issueCategory": null,
            "lastSeen": "2025-01-15T12:00:00Z",
            "occurrences": 100,
            "projectSlug": "test-project",
            "reporter": null,
            "seerActionability": null,
            "shortId": "PROJ-123",
            "status": "unresolved",
            "substatus": null,
            "title": "Test Error",
            "url": "https://test-org.sentry.io/issues/PROJ-123",
            "usersImpacted": 50,
          },
        ],
        "notes": [],
        "presentationHint": "Cards work well for these issues, with status, assignee, and issue ID links visible. Please tell the user this dashboard link is available if they want to open the results in Sentry.",
        "query": "is:unresolved",
        "suggestedActions": [
          {
            "arguments": {
              "organizationSlug": "test-org",
              "resourceId": "PROJ-123",
              "resourceType": "issue",
            },
            "reason": "Inspect the first matching issue.",
            "toolName": "get_sentry_resource",
            "type": "tool_call",
          },
        ],
        "url": "https://test-org.sentry.io/issues/?query=is%3Aunresolved",
      }
    `);
  });

  it("keeps Sentry's rejection when the AI provider is unavailable", async () => {
    mockGenerateText.mockRejectedValue(
      new APICallError({
        message: "Workspace budget exceeded",
        url: "https://openrouter.ai/api/v1/chat/completions",
        requestBodyValues: {},
        statusCode: 402,
        isRetryable: false,
      }),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("query")).toBe(
            "is:unresolved userCount:>lots",
          );
          expect(url.searchParams.get("sort")).toBe("freq");
          return HttpResponse.json(
            { detail: "Invalid number: lots" },
            { status: 400 },
          );
        },
      ),
    );

    await expect(
      runSearch(
        {
          organizationSlug: "test-org",
          query: "is:unresolved userCount:>lots",
          sort: "freq",
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      ),
    ).rejects.toThrow("Invalid number: lots");
    expect(mockGenerateText).toHaveBeenCalled();
  });

  it("keeps Sentry's rejection when the AI SDK wraps a provider outage in RetryError", async () => {
    const serverError = new APICallError({
      message: "Internal server error",
      url: "https://openrouter.ai/api/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 503,
      isRetryable: true,
    });
    mockGenerateText.mockRejectedValue(
      new RetryError({
        message: "Failed after 3 attempts. Last error: Internal server error",
        reason: "maxRetriesExceeded",
        errors: [serverError, serverError, serverError],
      }),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("query")).toBe(
            "is:unresolved userCount:>lots",
          );
          expect(url.searchParams.get("sort")).toBe("date");
          return HttpResponse.json(
            { detail: "Invalid number: lots" },
            { status: 400 },
          );
        },
      ),
    );

    await expect(
      runSearch(
        {
          organizationSlug: "test-org",
          query: "is:unresolved userCount:>lots",
          sort: "date",
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      ),
    ).rejects.toThrow("Invalid number: lots");
    expect(mockGenerateText).toHaveBeenCalled();
  });

  it("should search issues with direct query syntax (no agent)", async () => {
    process.env["OPENAI_API_KEY"] = "";
    process.env["ANTHROPIC_API_KEY"] = "";
    process.env["OPENROUTER_API_KEY"] = "";

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("query")).toBe(
            "is:unresolved is:unassigned",
          );
          expect(url.searchParams.get("sort")).toBe("freq");
          return HttpResponse.json([
            {
              id: "123",
              shortId: "PROJ-123",
              title: "Test Error",
              status: "unresolved",
              count: "100",
              userCount: 50,
              firstSeen: "2025-01-15T10:00:00Z",
              lastSeen: "2025-01-15T12:00:00Z",
              permalink: "https://sentry.io/issues/123/",
              project: {
                id: "456",
                slug: "test-project",
                name: "Test Project",
              },
              culprit: "test.function",
            },
          ]);
        },
      ),
    );

    const result = await runSearch(
      {
        organizationSlug: "test-org",
        query: "is:unresolved is:unassigned",
        sort: "freq",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );

    // Should NOT have called the AI agent
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(result.issues.map(({ shortId, title }) => [shortId, title])).toEqual(
      [["PROJ-123", "Test Error"]],
    );
  });

  it("suggests only follow-ups the session can call", async () => {
    process.env["OPENAI_API_KEY"] = "";
    process.env["ANTHROPIC_API_KEY"] = "";
    process.env["OPENROUTER_API_KEY"] = "";

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("query")).toBe("is:unresolved");
          return HttpResponse.json([
            {
              id: "123",
              shortId: "PROJ-123",
              title: "Test Error",
              status: "unresolved",
              count: "100",
              userCount: 50,
              firstSeen: "2025-01-15T10:00:00Z",
              lastSeen: "2025-01-15T12:00:00Z",
              permalink: "https://sentry.io/issues/123/",
              project: {
                id: "456",
                slug: "test-project",
                name: "Test Project",
              },
              culprit: "test.function",
            },
          ]);
        },
      ),
    );

    const result = await runSearch(
      {
        organizationSlug: "test-org",
        query: "is:unresolved",
        sort: "date",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      {
        ...mockContext,
        availableToolNames: new Set([
          "execute_sentry_tool",
          "find_organizations",
          "find_projects",
          "get_sentry_resource",
          "search_events",
          "search_issues",
          "search_sentry_tools",
        ]),
        directToolNames: new Set([
          "execute_sentry_tool",
          "find_organizations",
          "find_projects",
          "get_sentry_resource",
          "search_events",
          "search_issues",
          "search_sentry_tools",
        ]),
      },
    );

    expect(result.issues.map((issue) => issue.shortId)).toEqual(["PROJ-123"]);
    expect(result.suggestedActions.map((action) => action.toolName)).toEqual([
      "get_sentry_resource",
    ]);
  });

  it("runs a query written in Sentry syntax as written, without the agent", async () => {
    const explicitQuery =
      "is:for_review release:latest assigned:me issue.priority:high";
    mockGenerateText.mockResolvedValue(
      mockAIResponse("is:for_review assigned:me", "date"),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("query")).toBe(explicitQuery);
          expect(url.searchParams.get("sort")).toBe("date");
          return HttpResponse.json([
            {
              id: "123",
              shortId: "PROJ-123",
              title: "Needs Review",
              status: "unresolved",
              count: "5",
              userCount: 2,
              firstSeen: "2025-01-15T10:00:00Z",
              lastSeen: "2025-01-15T12:00:00Z",
              permalink: "https://sentry.io/issues/123/",
              culprit: "test.function",
              project: {
                id: "456",
                slug: "test-project",
                name: "Test Project",
              },
            },
          ]);
        },
      ),
    );

    const result = await runSearch(
      {
        organizationSlug: "test-org",
        query: explicitQuery,
        sort: "date",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(result.executedSearch.query).toBe(explicitQuery);
    expect(result.issues.map(({ shortId, title }) => [shortId, title])).toEqual(
      [["PROJ-123", "Needs Review"]],
    );
  });

  it("suggests a fix, without running it, after Sentry rejects a query", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("is:unresolved userCount:>100", "date"),
    );

    const queries: Array<string | null> = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const query = new URL(request.url).searchParams.get("query");
          queries.push(query);
          if (query === "is:unresolved userCount:>lots") {
            return HttpResponse.json(
              { detail: "Invalid number: lots" },
              { status: 400 },
            );
          }
          return HttpResponse.json([]);
        },
      ),
    );

    await expect(
      runSearch(
        {
          organizationSlug: "test-org",
          query: "is:unresolved userCount:>lots",
          sort: "date",
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      ),
    ).rejects.toThrow(
      /Invalid number: lots[\s\S]*Suggested request, not run: query `is:unresolved userCount:>100`/,
    );

    expect(queries).toEqual(["is:unresolved userCount:>lots"]);
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockGenerateText.mock.calls[0])).toContain(
      "Sentry rejected it as written",
    );
  });

  it("keeps Sentry's rejection of the query as written next to the suggestion", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("is:unresolved userCount:>many", "date"),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) =>
          HttpResponse.json(
            {
              detail: `Invalid number: ${new URL(request.url).searchParams.get("query")}`,
            },
            { status: 400 },
          ),
      ),
    );

    await expect(
      runSearch(
        {
          organizationSlug: "test-org",
          query: "is:unresolved userCount:>lots",
          sort: "date",
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      ),
    ).rejects.toThrow("Invalid number: is:unresolved userCount:>lots");
  });

  it("runs a mixed query as written and skips the agent when nothing matched", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("is:unresolved level:error", "date"),
    );

    const queries: Array<string | null> = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          queries.push(new URL(request.url).searchParams.get("query"));
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await runSearch(
      {
        organizationSlug: "test-org",
        query: "is:unresolved store:853 checkout errors",
        sort: "date",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );

    expect(queries).toEqual(["is:unresolved store:853 checkout errors"]);
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(result.notes).not.toContainEqual(
      expect.stringContaining("Suggested request"),
    );
  });

  it("rejects OR terms instead of letting the agent turn them into AND", async () => {
    mockGenerateText.mockResolvedValue(
      mockAIResponse("is:unresolved queue worker", "date"),
    );

    const listIssues = vi.fn(() => HttpResponse.json([]));
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/", listIssues),
    );

    await expect(
      searchIssues.handler(
        {
          organizationSlug: "test-org",
          query: "is:unresolved (queue OR worker)",
          sort: "date",
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      ),
    ).rejects.toMatchObject({
      name: "UserInputError",
      message: expect.stringContaining(
        "Sentry query: is:unresolved (queue OR worker)",
      ),
    });
    expect(listIssues).not.toHaveBeenCalled();
  });

  it("should handle project slug parameter", async () => {
    process.env["OPENAI_API_KEY"] = "";
    process.env["ANTHROPIC_API_KEY"] = "";
    process.env["OPENROUTER_API_KEY"] = "";

    mswServer.use(
      http.get("https://sentry.io/api/0/projects/*/*/", ({ request }) => {
        expect(new URL(request.url).pathname).toBe(
          "/api/0/projects/MyOrg/MyProject/",
        );
        return HttpResponse.json({
          id: "789",
          slug: "MyProject",
          name: "My Project",
        });
      }),
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.pathname).toBe("/api/0/organizations/MyOrg/issues/");
          expect(url.searchParams.get("project")).toBe("789");
          expect(url.searchParams.get("statsPeriod")).toBe("30d");
          return HttpResponse.json([]);
        },
      ),
    );

    const params = prepareToolParams({
      tool: searchIssues,
      params: {
        organizationSlug: " MyOrg ",
        query: "is:unresolved",
        sort: "date",
        projectSlugOrId: " MyProject ",
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      context: mockContext,
    }) as Parameters<typeof searchIssues.handler>[0];

    const result = await runSearch(params, mockContext);

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(result.issues).toEqual([]);
    expect(result.notes).toEqual([EMPTY_NOTE]);
  });

  it("should handle numeric project ID", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse("", "date"));

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("project")).toBe("123456");
          expect(url.searchParams.get("statsPeriod")).toBe("30d");
          return HttpResponse.json([]);
        },
      ),
    );

    await runSearch(
      {
        organizationSlug: "test-org",
        query: "all issues",
        sort: "date",
        projectSlugOrId: "123456",
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );
  });

  it("should pass sort parameter to API", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse("", "freq"));

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          const sort = url.searchParams.get("sort");
          expect(sort).toBe("freq");
          return HttpResponse.json([]);
        },
      ),
    );

    await runSearch(
      {
        organizationSlug: "test-org",
        query: "",
        sort: "freq",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );
  });

  it("should default to date sort when agent returns null", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse("", null));

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          const sort = url.searchParams.get("sort");
          expect(sort).toBe("date");
          return HttpResponse.json([]);
        },
      ),
    );

    await runSearch(
      {
        organizationSlug: "test-org",
        query: "all issues",
        sort: "date",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );
  });

  it("should respect custom limit parameter", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse());

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          const url = new URL(request.url);
          const limit = url.searchParams.get("limit");
          expect(limit).toBe("25");
          return HttpResponse.json([]);
        },
      ),
    );

    await runSearch(
      {
        organizationSlug: "test-org",
        query: "test",
        sort: "date",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 25,
        period: "30d",
      },
      mockContext,
    );
  });

  it("should handle empty results", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse());

    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/", () => {
        return HttpResponse.json([]);
      }),
    );

    const result = await runSearch(
      {
        organizationSlug: "test-org",
        query: "is:unresolved",
        sort: "date",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );

    expect(result.issues).toEqual([]);
    expect(result.notes).toEqual([EMPTY_NOTE]);
  });

  it.each([
    [
      "top unresolved errors today",
      [
        "`query` ran as written, so Sentry searched for its words as literal text and found nothing. Retry with Sentry search syntax, such as `is:unresolved level:error`, and use `period` for the time range.",
        EMPTY_NOTE,
      ],
    ],
    ["is:unresolved level:error", [EMPTY_NOTE]],
    ["firstSeen:-24h userCount:>100", [EMPTY_NOTE]],
    ["TypeError", [EMPTY_NOTE]],
    ['"connection reset by peer"', [EMPTY_NOTE]],
  ])(
    "notes a plain-words query that finds nothing (no agent): %s",
    async (query, notes) => {
      process.env["OPENAI_API_KEY"] = "";
      process.env["ANTHROPIC_API_KEY"] = "";
      process.env["OPENROUTER_API_KEY"] = "";
      mswServer.use(
        http.get("https://sentry.io/api/0/organizations/*/issues/", () =>
          HttpResponse.json([]),
        ),
      );

      const result = await runSearch(
        {
          organizationSlug: "test-org",
          query,
          sort: "date",
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      );

      expect(mockGenerateText).not.toHaveBeenCalled();
      expect(result.notes).toEqual(notes);
    },
  );

  it("should handle all sort options", async () => {
    const sortOptions: Array<"date" | "freq" | "new" | "user" | "recommended"> =
      ["date", "freq", "new", "user", "recommended"];

    for (const sortOption of sortOptions) {
      mockGenerateText.mockResolvedValue(mockAIResponse("", sortOption));

      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/*/issues/",
          ({ request }) => {
            const url = new URL(request.url);
            const sort = url.searchParams.get("sort");
            expect(sort).toBe(sortOption);
            return HttpResponse.json([]);
          },
        ),
      );

      // oxlint-disable-next-line no-await-in-loop -- each sort option installs its own handler on the shared MSW server
      await runSearch(
        {
          organizationSlug: "test-org",
          query: "test",
          sort: sortOption,
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      );
    }
  });

  it("maps issue fields without the upstream passthrough", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse("", "date"));

    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/", () => {
        return HttpResponse.json([
          {
            id: "123",
            shortId: "PROJ-123",
            title: "Test Error",
            status: "unresolved",
            count: "100",
            userCount: 50,
            level: "error",
            firstSeen: "2025-01-15T10:00:00Z",
            lastSeen: "2025-01-15T12:00:00Z",
            permalink: "https://sentry.io/issues/123/",
            project: {
              id: "456",
              slug: "test-project",
              name: "Test Project",
            },
            culprit: "test.function",
          },
        ]);
      }),
    );

    const result = await runSearch(
      {
        organizationSlug: "test-org",
        query: "all issues",
        sort: "date",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );

    expect(result.query).toBe("all issues");
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({
      shortId: "PROJ-123",
      title: "Test Error",
      status: "unresolved",
      occurrences: 100,
      usersImpacted: 50,
    });
    expect(result.issues[0]).not.toHaveProperty("level");
  });

  it("rewrites unsupported OR and parentheses before calling the API (no agent)", async () => {
    process.env["OPENAI_API_KEY"] = "";
    process.env["ANTHROPIC_API_KEY"] = "";
    process.env["OPENROUTER_API_KEY"] = "";

    let sentQuery: string | null = null;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/*/issues/",
        ({ request }) => {
          sentQuery = new URL(request.url).searchParams.get("query");
          return HttpResponse.json([]);
        },
      ),
    );

    const result = await runSearch(
      {
        organizationSlug: "test-org",
        query: "is:unresolved (is:regressed OR is:escalating)",
        sort: "date",
        projectSlugOrId: null,
        regionUrl: null,
        limit: 10,
        period: "30d",
      },
      mockContext,
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(sentQuery).toBe("is:unresolved substatus:[regressed,escalating]");
    expect(result.executedSearch.query).toBe(
      "is:unresolved substatus:[regressed,escalating]",
    );
    expect(result.notes[0]).toContain(
      "Ran `is:unresolved substatus:[regressed,escalating]`.",
    );
  });

  it("rejects a query that issue search can't express", async () => {
    const listIssues = vi.fn(() => HttpResponse.json([]));
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/", listIssues),
    );

    await expect(
      searchIssues.handler(
        {
          organizationSlug: "test-org",
          query: "level:error OR assigned:me",
          sort: "date",
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      ),
    ).rejects.toMatchObject({
      name: "UserInputError",
      message: expect.stringContaining(
        "Sentry query: level:error OR assigned:me",
      ),
    });
    expect(listIssues).not.toHaveBeenCalled();
  });

  it("should validate project slug format", async () => {
    await expect(
      searchIssues.handler(
        {
          organizationSlug: "test-org",
          query: "test",
          sort: "date",
          projectSlugOrId: "invalid@slug",
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      ),
    ).rejects.toThrow();
  });

  it("should handle API errors gracefully", async () => {
    mockGenerateText.mockResolvedValue(mockAIResponse());

    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/*/issues/", () => {
        return HttpResponse.json(
          { detail: "Organization not found" },
          { status: 404 },
        );
      }),
    );

    await expect(
      searchIssues.handler(
        {
          organizationSlug: "nonexistent-org",
          query: "test",
          sort: "date",
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "30d",
        },
        mockContext,
      ),
    ).rejects.toThrow();
  });

  describe("time window alignment with period", () => {
    const issueResponse = () => [{ ...issueFixture, shortId: "SVC-1" }];

    const recordStatsPeriods = () => {
      const seen: Array<string | null> = [];
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/*/issues/",
          ({ request }) => {
            seen.push(new URL(request.url).searchParams.get("statsPeriod"));
            return HttpResponse.json(issueResponse());
          },
        ),
      );
      return seen;
    };

    it("widens an omitted period to cover a wider query window", async () => {
      const seen = recordStatsPeriods();
      const params = prepareToolParams({
        tool: searchIssues,
        params: {
          organizationSlug: "test-org",
          query: "is:unresolved lastSeen:-90d",
        },
        context: mockContext,
      }) as Parameters<typeof searchIssues.handler>[0];

      const result = await runSearch(params, mockContext);

      expect(seen).toEqual(["90d"]);
      expect(result.executedSearch).toEqual({
        query: "is:unresolved lastSeen:-90d",
        sort: "date",
        period: "90d",
        projectSlugOrId: null,
      });
      expect(result.notes).toEqual([]);
    });

    it.each([
      "is:unresolved firstSeen:-60d",
      "is:unresolved timestamp:-45d",
      "is:unresolved event.timestamp:-8w",
      "is:unresolved activeSince:-60d",
    ])("widens an omitted period for %s", async (query) => {
      const seen = recordStatsPeriods();
      const params = prepareToolParams({
        tool: searchIssues,
        params: { organizationSlug: "test-org", query },
        context: mockContext,
      }) as Parameters<typeof searchIssues.handler>[0];

      const result = await runSearch(params, mockContext);

      expect(seen).toEqual(["90d"]);
      expect(result.executedSearch.period).toBe("90d");
      expect(result.notes).toEqual([]);
    });

    it("keeps the 30d default for a shorter query window", async () => {
      const seen = recordStatsPeriods();
      const params = prepareToolParams({
        tool: searchIssues,
        params: {
          organizationSlug: "test-org",
          query: "is:unresolved lastSeen:-7d",
        },
        context: mockContext,
      }) as Parameters<typeof searchIssues.handler>[0];

      const result = await runSearch(params, mockContext);

      expect(seen).toEqual(["30d"]);
      expect(result.executedSearch.period).toBe("30d");
      expect(result.notes).toEqual([]);
    });

    it("preserves an explicit period and explains the wider query window", async () => {
      const seen = recordStatsPeriods();

      const result = await runSearch(
        {
          organizationSlug: "test-org",
          query: "is:unresolved lastSeen:-30d",
          sort: "date",
          projectSlugOrId: null,
          regionUrl: null,
          limit: 10,
          period: "7d",
        },
        mockContext,
      );

      expect(seen).toEqual(["7d"]);
      expect(result.executedSearch.period).toBe("7d");
      expect(result.notes.join(" ")).toContain('Pass `period: "30d"`');
    });

    it("explains the 90d cap instead of silently narrowing a wider window", async () => {
      const seen = recordStatsPeriods();
      const params = prepareToolParams({
        tool: searchIssues,
        params: {
          organizationSlug: "test-org",
          query: "is:unresolved lastSeen:-180d",
        },
        context: mockContext,
      }) as Parameters<typeof searchIssues.handler>[0];

      const result = await runSearch(params, mockContext);

      expect(seen).toEqual(["90d"]);
      expect(result.executedSearch.period).toBe("90d");
      expect(result.notes.join(" ")).toContain("capped the search at `90d`");
    });
  });
});
