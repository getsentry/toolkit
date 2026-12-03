import { mswServer } from "@sentry/mcp-server-mocks";
import { APICallError, generateText } from "ai";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiValidationError } from "../../api-client";
import { UserInputError } from "../../errors";
import { runSearchEvents } from "../support/search-events/search";
import searchEvents from "./search-events";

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

describe("search_events", () => {
  const mockGenerateText = vi.mocked(generateText);

  // Helper to create AI response for different datasets
  const mockAIResponse = (
    dataset: "errors" | "logs" | "spans" | "metrics" | "profiles" | "replays",
    query = "test query",
    fields?: string[],
    errorMessage?: string,
    sort?: string,
    timeRange?: { statsPeriod: string } | { start: string; end: string },
    environment?: string | string[] | null,
  ) => {
    const defaultFields = {
      errors: ["issue", "title", "project", "timestamp", "level", "message"],
      logs: ["timestamp", "project", "message", "severity", "trace"],
      spans: [
        "span.op",
        "span.description",
        "span.duration",
        "transaction",
        "timestamp",
        "project",
      ],
      metrics: [
        "timestamp",
        "project",
        "metric.name",
        "metric.type",
        "metric.unit",
        "value",
        "trace",
      ],
      profiles: [
        "project",
        "profile.id",
        "timestamp",
        "transaction",
        "transaction.duration",
        "release",
        "trace",
      ],
      replays: [],
    };

    const defaultSorts = {
      errors: "-timestamp",
      logs: "-timestamp",
      spans: "-span.duration",
      metrics: "-timestamp",
      profiles: "-timestamp",
      replays: "-started_at",
    };

    const output = errorMessage
      ? { error: errorMessage }
      : {
          dataset,
          query,
          fields: fields ?? defaultFields[dataset],
          sort: sort ?? defaultSorts[dataset],
          environment: environment ?? null,
          timeRange: timeRange ?? null,
          explanation: "Test query translation",
        };

    return {
      text: JSON.stringify(output),
      experimental_output: output,
      finishReason: "stop" as const,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      warnings: [] as const,
    } as any;
  };

  const validEventsValidationResponse = {
    valid: true,
    projects: [],
    dataset: [],
    environment: [],
    field: [],
    query: { valid: true, error: null, fields: [] },
    orderby: [],
  };

  const mockValidEventsValidation = () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/:orgSlug/events/validate/",
        () => HttpResponse.json(validEventsValidationResponse),
      ),
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Drop queued one-off responses a test left unused.
    mockGenerateText.mockReset();
    process.env["OPENAI_API_KEY"] = "test-key";
    process.env["OPENROUTER_API_KEY"] = "";
    mockGenerateText.mockResolvedValue(mockAIResponse("errors"));
    mockValidEventsValidation();
  });

  it("falls back to the original query when the AI provider is unavailable", async () => {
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
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("errors");
          expect(url.searchParams.get("query")).toBe("level:error");
          expect(url.searchParams.get("sort")).toBe("-timestamp");
          return HttpResponse.json({ data: [] });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        dataset: "errors",
        query: "level:error",
        fields: null,
        sort: null,
        period: "24h",
        limit: 10,
        includeExplanation: false,
      },
      {
        accessToken: "test-token",
        userId: "user-123",
        clientId: "client-123",
        grantedSkills: new Set(),
        constraints: {},
        sentryHost: "sentry.io",
        availableToolNames: new Set(["submit_feedback_to_sentry_team"]),
      },
    );

    expect(result).toContain("No results found");
    // The query was not rewritten, so an empty result is not a translation bug.
    expect(result).not.toContain("submit_feedback_to_sentry_team");
  });

  it("rewrites numeric issue IDs to issue.id for the errors dataset", async () => {
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse("errors", "issue:7844703743 level:error"),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("errors");
          expect(url.searchParams.get("query")).toBe(
            "issue.id:7844703743 level:error",
          );
          return HttpResponse.json({ data: [] });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        dataset: "errors",
        query: "issue:7844703743 level:error",
        fields: null,
        sort: null,
        period: "24h",
        limit: 10,
        includeExplanation: false,
      },
      {
        accessToken: "test-token",
        userId: "user-123",
        clientId: "client-123",
        grantedSkills: new Set(),
        constraints: {},
        sentryHost: "sentry.io",
      },
    );

    expect(result).toContain("No results found");
  });

  it("should handle spans dataset queries", async () => {
    // Mock AI response for spans dataset

    // Mock the Sentry API response
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          return HttpResponse.json({
            data: [
              {
                id: "span1",
                "span.op": "db.query",
                "span.description": "SELECT * FROM users",
                "span.duration": 1500,
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: 'span.op:"db.query"',
        dataset: "spans",
        fields: ["span.op", "span.description", "span.duration"],
        sort: "-timestamp",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );
    expect(result).toContain("span1");
    expect(result).toContain("db.query");
  });

  it("should execute complete structured search requests without agent rewriting", async () => {
    const query =
      'transaction:"VPN connections" tags[type]:Unified tags[country]:CN';
    const fields = [
      "tags[type]",
      "tags[sequence]",
      "span.status",
      "tags[reason]",
      "count()",
    ];

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          expect(url.searchParams.get("query")).toBe(query);
          expect(url.searchParams.getAll("field")).toEqual(fields);
          expect(url.searchParams.get("sort")).toBe("-count()");
          expect(url.searchParams.get("statsPeriod")).toBe("7d");

          return HttpResponse.json({
            data: [
              {
                "tags[type]": "Unified",
                "tags[sequence]": "42",
                "span.status": "ok",
                "tags[reason]": "allowed",
                "count()": 3,
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query,
        dataset: "spans",
        fields,
        sort: "-count()",
        period: "7d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(result).toContain('"tags[type]": "Unified"');
    expect(result).toContain(
      '- Query: `transaction:"VPN connections" tags[type]:Unified tags[country]:CN`',
    );
    expect(result).toContain(
      "- Fields: `tags[type]`, `tags[sequence]`, `span.status`, `tags[reason]`, `count()`",
    );
  });

  it("flags an unknown environment even on the structured (non-agent) path", async () => {
    const query = 'transaction:"checkout" environment:nonexistent-xyz';
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/environments/",
        () =>
          HttpResponse.json([
            { id: "1", name: "production" },
            { id: "2", name: "development" },
          ]),
      ),
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () =>
        HttpResponse.json({ data: [{ id: "1" }] }),
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query,
        dataset: "spans",
        fields: ["id", "timestamp"],
        sort: "-timestamp",
        period: "24h",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    // No agent runs, but the env typo in the query is still caught + surfaced.
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(result).toContain("not found in this organization");
    expect(result).toContain("nonexistent-xyz");
    expect(result).toContain("`production`");
  });

  it("should link directly to AI conversation details for a single conversation id filter", async () => {
    const query = 'gen_ai.conversation.id:"14365297"';

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          expect(url.searchParams.get("query")).toBe(query);

          return HttpResponse.json({
            data: [
              {
                id: "span1",
                "span.op": "ai.pipeline",
                "span.description": "AI conversation",
                "span.duration": 120,
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query,
        dataset: "spans",
        fields: ["span.op", "span.description", "span.duration"],
        sort: "-span.duration",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toContain(
      "https://test-org.sentry.io/explore/conversations/14365297/",
    );
    expect(result).not.toContain("https://test-org.sentry.io/explore/traces/");
  });

  it("should append environment filters for structured trace searches", async () => {
    const query =
      'transaction:"VPN connections" message:"environment: prod" tags[type]:Unified tags[country]:CN';
    const fields = ["tags[type]", "count()"];

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          expect(url.searchParams.get("query")).toBe(
            `${query} environment:production`,
          );
          expect(url.searchParams.getAll("field")).toEqual(fields);

          return HttpResponse.json({
            data: [
              {
                "tags[type]": "Unified",
                "count()": 3,
              },
            ],
          });
        },
      ),
    );

    await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query,
        dataset: "spans",
        fields,
        sort: "-count()",
        period: "7d",
        environment: "production",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it("runs structured trace queries with explicit fields as written", async () => {
    const query =
      'transaction:"VPN connections" tags[type]:Unified tags[country]:CN';
    const fields = ["tags[type]", "tags[sequence]", "count()"];

    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse(
        "spans",
        'transaction:"VPN connections" tags[country]:CN',
        ["span.status", "count()"],
        undefined,
        "-count()",
        { statsPeriod: "24h" },
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          expect(url.searchParams.get("query")).toBe(query);
          expect(url.searchParams.getAll("field")).toEqual(fields);
          expect(url.searchParams.get("sort")).toBe("-count()");
          expect(url.searchParams.get("statsPeriod")).toBe("7d");

          return HttpResponse.json({
            data: [
              {
                "tags[type]": "Unified",
                "tags[sequence]": "42",
                "count()": 3,
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query,
        dataset: "spans",
        fields,
        sort: null,
        period: "7d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(result).toContain('"tags[type]": "Unified"');
    expect(result).toContain('"tags[sequence]": "42"');
  });

  it("should include the sort field even when caller's explicit fields omit it", async () => {
    // Sentry rejects requests whose sort column isn't in the selected fields,
    // so the handler must append the sort field before issuing the request.
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse(
        "errors",
        "level:error",
        ["title", "issue", "message", "timestamp"],
        undefined,
        "-timestamp",
      ),
    );

    let capturedFields: string[] | undefined;
    let capturedSort: string | null | undefined;

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          capturedFields = url.searchParams.getAll("field");
          capturedSort = url.searchParams.get("sort");
          return HttpResponse.json({ data: [] });
        },
      ),
    );

    await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "level:error",
        dataset: "errors",
        fields: ["title", "issue", "message"],
        sort: "-timestamp",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(capturedSort).toBe("-timestamp");
    expect(capturedFields).toContain("timestamp");
  });

  it("should not append a non-aggregate sort to aggregate fields", async () => {
    // Adding a non-aggregate column to an aggregate query expands the
    // GROUP BY and silently corrupts the result, so leave the request
    // alone and let Sentry's 400 propagate.
    let capturedFields: string[] | undefined;
    let capturedSort: string | null | undefined;

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          capturedFields = url.searchParams.getAll("field");
          capturedSort = url.searchParams.get("sort");
          return HttpResponse.json({ data: [{ id: "1" }] });
        },
      ),
    );

    await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: 'span.op:"db.query"',
        dataset: "spans",
        fields: ["span.op", "count()"],
        sort: "-timestamp",
        period: "7d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(capturedSort).toBe("-timestamp");
    expect(capturedFields).toEqual(["span.op", "count()"]);
  });

  it("should append an aggregate sort that isn't already in fields", async () => {
    // Aggregate sort columns can safely be added to an aggregate query —
    // Sentry treats them as additional aggregations, not GROUP BY columns.
    let capturedFields: string[] | undefined;
    let capturedSort: string | null | undefined;

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          capturedFields = url.searchParams.getAll("field");
          capturedSort = url.searchParams.get("sort");
          return HttpResponse.json({ data: [{ id: "1" }] });
        },
      ),
    );

    await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: 'span.op:"db.query"',
        dataset: "spans",
        fields: ["span.op", "count()"],
        sort: "-count_unique(user.id)",
        period: "7d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(capturedSort).toBe("-count_unique(user.id)");
    expect(capturedFields).toEqual([
      "span.op",
      "count()",
      "count_unique(user.id)",
    ]);
  });

  it("adds the environment filter once to a structured trace query", async () => {
    const query =
      'transaction:"VPN connections" tags[type]:Unified tags[country]:CN';
    const expectedQuery = `${query} environment:production`;
    const fields = ["tags[type]", "count()"];

    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse(
        "spans",
        `${expectedQuery} has:span.status`,
        ["span.status", "count()"],
        undefined,
        "-count()",
        { statsPeriod: "24h" },
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          expect(url.searchParams.get("query")).toBe(expectedQuery);
          expect(url.searchParams.getAll("field")).toEqual(fields);

          return HttpResponse.json({
            data: [
              {
                "tags[type]": "Unified",
                "count()": 3,
              },
            ],
          });
        },
      ),
    );

    await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query,
        dataset: "spans",
        fields,
        sort: null,
        period: "7d",
        environment: "production",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it("ignores filters the agent would add to a structured trace query", async () => {
    const query =
      'transaction:"VPN connections" tags[type]:Unified tags[country]:CN';
    const repairedQuery = `${query} has:span.status`;
    const fields = ["tags[type]", "tags[sequence]", "count()"];

    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse(
        "spans",
        repairedQuery,
        ["span.status", "count()"],
        undefined,
        "-count()",
        { statsPeriod: "24h" },
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          expect(url.searchParams.get("query")).toBe(query);
          expect(url.searchParams.getAll("field")).toEqual(fields);

          return HttpResponse.json({
            data: [
              {
                "tags[type]": "Unified",
                "tags[sequence]": "42",
                "count()": 3,
              },
            ],
          });
        },
      ),
    );

    await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query,
        dataset: "spans",
        fields,
        sort: null,
        period: "7d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it("keeps filter values in a structured trace query the agent would change", async () => {
    const query = "tags[sequence]:2 tags[type]:Unified";
    const fields = ["tags[type]", "tags[sequence]", "count()"];

    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse(
        "spans",
        "tags[sequence]:20 tags[type]:Unified has:span.status",
        ["span.status", "count()"],
        undefined,
        "-count()",
        { statsPeriod: "24h" },
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          expect(url.searchParams.get("query")).toBe(query);
          expect(url.searchParams.getAll("field")).toEqual(fields);

          return HttpResponse.json({
            data: [
              {
                "tags[type]": "Unified",
                "tags[sequence]": "2",
                "count()": 1,
              },
            ],
          });
        },
      ),
    );

    await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query,
        dataset: "spans",
        fields,
        sort: null,
        period: "7d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it("keeps quoted filter values in a structured trace query the agent would change", async () => {
    const query =
      'transaction:"VPN connections" tags[type]:Unified tags[country]:CN';
    const fields = ["tags[type]", "tags[sequence]", "count()"];

    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse(
        "spans",
        'transaction:"VPN adventures" connections" tags[type]:Unified tags[country]:CN has:span.status',
        ["span.status", "count()"],
        undefined,
        "-count()",
        { statsPeriod: "24h" },
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          expect(url.searchParams.get("query")).toBe(query);
          expect(url.searchParams.getAll("field")).toEqual(fields);

          return HttpResponse.json({
            data: [
              {
                "tags[type]": "Unified",
                "tags[sequence]": "2",
                "count()": 1,
              },
            ],
          });
        },
      ),
    );

    await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query,
        dataset: "spans",
        fields,
        sort: null,
        period: "7d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it("should handle metrics dataset queries", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("tracemetrics");
          expect(url.searchParams.get("sort")).toBe(
            "-p95(value,http.request.duration,distribution,millisecond)",
          );
          return HttpResponse.json({
            data: [
              {
                transaction: "GET /api/users",
                "p95(value,http.request.duration,distribution,millisecond)": 320,
                "count(value,http.request.duration,distribution,millisecond)": 42,
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        sort: "-p95(value,http.request.duration,distribution,millisecond)",
        fields: [
          "transaction",
          "p95(value,http.request.duration,distribution,millisecond)",
          "count(value,http.request.duration,distribution,millisecond)",
        ],
        dataset: "metrics",
        regionUrl: null,
        projectSlug: null,
        query: "",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toMatchInlineSnapshot(`
      "# Search Results for "metrics events"

      **Suggested presentation:** A compact table with grouping labels and units works well for these metric aggregates.

      ## Executed Search
      - Dataset: \`metrics\`
      - Query: \`(empty)\`
      - Fields: \`transaction\`, \`p95(value,http.request.duration,distribution,millisecond)\`, \`count(value,http.request.duration,distribution,millisecond)\`
      - Sort: \`-p95(value,http.request.duration,distribution,millisecond)\`
      - Time range: Last 14d

      **View these results in Sentry**:
      https://test-org.sentry.io/explore/metrics/?project=-1&statsPeriod=14d&metric=%7B%22metric%22%3A%7B%22name%22%3A%22http.request.duration%22%2C%22type%22%3A%22distribution%22%2C%22unit%22%3A%22millisecond%22%7D%2C%22query%22%3A%22%22%2C%22aggregateFields%22%3A%5B%7B%22yAxes%22%3A%5B%22p95%28value%2Chttp.request.duration%2Cdistribution%2Cmillisecond%29%22%5D%7D%2C%7B%22yAxes%22%3A%5B%22count%28value%2Chttp.request.duration%2Cdistribution%2Cmillisecond%29%22%5D%7D%2C%7B%22groupBy%22%3A%22transaction%22%7D%5D%2C%22aggregateSortBys%22%3A%5B%7B%22field%22%3A%22p95%28value%2Chttp.request.duration%2Cdistribution%2Cmillisecond%29%22%2C%22kind%22%3A%22desc%22%7D%5D%2C%22mode%22%3A%22aggregate%22%7D
      Please tell the user this dashboard link is available if they want to open the results in Sentry.

      Found 1 aggregate result:

      \`\`\`json
      [
        {
          "transaction": "GET /api/users",
          "p95(value,http.request.duration,distribution,millisecond)": 320,
          "count(value,http.request.duration,distribution,millisecond)": 42
        }
      ]
      \`\`\`

      ## Next Steps

      - Open the Metrics page link above to refine the selected metric
      - Drill into a specific sample by opening its Trace URL or using \`get_sentry_resource\` with that trace ID
      - Metrics do not expose a standalone detail resource here; use the related trace for deeper inspection
      - Group by additional attributes to break down the metric further
      - Switch between samples and aggregates in Sentry for deeper analysis
      "
    `);
  });

  it("should request trace metric identity fields for metrics sample queries", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);

          expect(url.searchParams.getAll("field")).toEqual([
            "timestamp",
            "value",
            "metric.name",
            "metric.type",
            "metric.unit",
          ]);

          return HttpResponse.json({
            data: [
              {
                timestamp: "2026-04-13T14:19:18+00:00",
                value: 12.4,
                trace: "6a477f5b0f31ef7b6b9b5e1dea66c91d",
                "metric.name": "http.request.duration",
                "metric.type": "distribution",
                "metric.unit": "millisecond",
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        sort: "-timestamp",
        fields: ["timestamp", "value"],
        dataset: "metrics",
        regionUrl: null,
        projectSlug: null,
        query: "",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(typeof result).toBe("string");
    if (typeof result !== "string") {
      throw new Error("Expected string result");
    }

    const urlMatch = result.match(/https:\/\/[^\n]+/);
    expect(urlMatch).not.toBeNull();

    const url = new URL(urlMatch![0]);
    const metricQuery = JSON.parse(url.searchParams.get("metric")!);

    expect(url.pathname).toBe("/explore/metrics/");
    expect(metricQuery.metric).toEqual({
      name: "http.request.duration",
      type: "distribution",
      unit: "millisecond",
    });
    expect(metricQuery.mode).toBe("samples");
    expect(metricQuery.aggregateFields).toEqual([{ yAxes: ["sum(value)"] }]);
  });

  it("should handle profiles dataset queries", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("profiles");
          return HttpResponse.json({
            data: [
              {
                project: "backend",
                "profile.id": "cfe78a5c892d4a64a962d837673398d2",
                timestamp: "2025-01-15T10:00:00Z",
                transaction: "/api/users",
                "transaction.duration": 120000000,
                release: "backend@1.2.3",
                trace: "a4d1aae7216b47ff8117cf4e09ce9d0a",
                "precise.start_ts": "2025-01-15T10:00:00Z",
                "precise.finish_ts": "2025-01-15T10:00:00.120Z",
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        sort: "-timestamp",
        fields: [
          "project",
          "profile.id",
          "timestamp",
          "transaction",
          "transaction.duration",
          "release",
          "trace",
          "precise.start_ts",
          "precise.finish_ts",
        ],
        dataset: "profiles",
        regionUrl: null,
        projectSlug: null,
        query: "transaction:/api/users",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toContain("https://test-org.sentry.io/explore/profiling/");
    expect(result).toContain(
      "https://test-org.sentry.io/explore/profiling/profile/backend/cfe78a5c892d4a64a962d837673398d2/flamegraph/",
    );
    expect(result).toContain("**transaction.duration**: 120ms");
  });

  it("should build continuous profile links when precise timestamps are exact strings", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("profiles");
          return HttpResponse.json({
            data: [
              {
                project: "backend",
                "profiler.id": "7d0d8b4ef0c74b07a3d48886e9b198e5",
                timestamp: "2025-01-15T10:00:00Z",
                transaction: "/api/users",
                "transaction.duration": 120000000,
                trace: "a4d1aae7216b47ff8117cf4e09ce9d0a",
                "precise.start_ts": "1736935200000000000",
                "precise.finish_ts": "1736935200120000000",
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        sort: "-timestamp",
        fields: [
          "project",
          "profiler.id",
          "timestamp",
          "transaction",
          "transaction.duration",
          "trace",
          "precise.start_ts",
          "precise.finish_ts",
        ],
        dataset: "profiles",
        regionUrl: null,
        projectSlug: null,
        query: "transaction:/api/users",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toContain(
      "https://test-org.sentry.io/explore/profiling/profile/backend/flamegraph/?profilerId=7d0d8b4ef0c74b07a3d48886e9b198e5&start=1736935200000000000&end=1736935200120000000",
    );
    expect(result).toContain("**transaction.duration**: 120ms");
  });

  it("should omit continuous profile links when precise timestamps are unsafe numbers", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("profiles");
          return HttpResponse.json({
            data: [
              {
                project: "backend",
                "profiler.id": "7d0d8b4ef0c74b07a3d48886e9b198e5",
                timestamp: "2025-01-15T10:00:00Z",
                transaction: "/api/users",
                "transaction.duration": 120000000,
                trace: "a4d1aae7216b47ff8117cf4e09ce9d0a",
                "precise.start_ts": 1736935200000000000,
                "precise.finish_ts": 1736935200120000000,
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        sort: "-timestamp",
        fields: [
          "project",
          "profiler.id",
          "timestamp",
          "transaction",
          "transaction.duration",
          "trace",
          "precise.start_ts",
          "precise.finish_ts",
        ],
        dataset: "profiles",
        regionUrl: null,
        projectSlug: null,
        query: "transaction:/api/users",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).not.toContain(
      "**Profile URL**: https://test-org.sentry.io/explore/profiling/profile/backend/flamegraph/?profilerId=7d0d8b4ef0c74b07a3d48886e9b198e5",
    );
    expect(result).toContain("**transaction.duration**: 120ms");
  });

  it("should preserve grouped profile fields in the explorer URL", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("profiles");
          return HttpResponse.json({
            data: [
              {
                release: "backend@1.2.3",
                "count()": 3,
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        sort: "-count()",
        fields: ["release", "count()"],
        dataset: "profiles",
        regionUrl: null,
        projectSlug: null,
        query: "",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(typeof result).toBe("string");
    if (typeof result !== "string") {
      throw new Error("Expected string result");
    }

    const urlMatch = result.match(/https:\/\/[^\n]+/);
    expect(urlMatch).not.toBeNull();

    const url = new URL(urlMatch![0]);

    expect(url.pathname).toBe("/explore/profiling/");
    expect(url.searchParams.get("sort")).toBe("-count()");
    expect(url.searchParams.getAll("field")).toEqual(["release", "count()"]);
  });

  it("should omit profile detail links when only project.name is selected", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("profiles");
          return HttpResponse.json({
            data: [
              {
                "project.name": "Backend API",
                "profile.id": "cfe78a5c892d4a64a962d837673398d2",
                timestamp: "2025-01-15T10:00:00Z",
                transaction: "/api/users",
                "transaction.duration": 120000000,
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        sort: "-timestamp",
        fields: [
          "project.name",
          "profile.id",
          "timestamp",
          "transaction",
          "transaction.duration",
        ],
        dataset: "profiles",
        regionUrl: null,
        projectSlug: null,
        query: "transaction:/api/users",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).not.toContain("**Profile URL**:");
    expect(result).not.toContain("/profile/Backend API/");
    expect(result).toContain("**project.name**: Backend API");
  });

  it("should handle replay dataset queries through search_events", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/replays/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("query")).toBe(
            "url:*checkout* count_errors:>0",
          );
          expect(url.searchParams.get("sort")).toBe("-count_errors");
          expect(url.searchParams.getAll("environment")).toEqual([
            "production",
            "staging",
          ]);
          expect(url.searchParams.get("statsPeriod")).toBe("24h");
          return HttpResponse.json({
            data: [
              {
                id: "7e07485f12f9416b8b1426260799b51f",
                duration: 576,
                environment: "production",
                count_errors: 2,
                count_rage_clicks: 1,
                count_dead_clicks: 3,
                started_at: "2025-01-15T10:00:00Z",
                browser: { name: "Chrome", version: "131.0.0" },
                user: { display_name: "Jane Doe", id: "user-42" },
                urls: ["/checkout", "/checkout/payment", "/checkout/confirm"],
                releases: ["frontend@1.2.3"],
                trace_ids: ["a4d1aae7216b47ff8117cf4e09ce9d0a"],
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        sort: "-count_errors",
        fields: [],
        dataset: "replays",
        regionUrl: null,
        projectSlug: null,
        query: "url:*checkout* count_errors:>0",
        environment: ["production", "staging"],
        period: "24h",
        limit: 10,
        includeExplanation: true,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toContain("https://test-org.sentry.io/explore/replays/");
    expect(result).toContain("environment=production&environment=staging");
    expect(result).toContain("Environment: production, staging");
    expect(result).toContain("- **User**: Jane Doe (id `user-42`)");
    expect(result).toContain("2 errors");
  });

  it("should handle errors dataset queries", async () => {
    // Mock AI response for errors dataset

    // Mock the Sentry API response
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("errors");
          expect(url.searchParams.getAll("field")).toEqual([
            "issue",
            "title",
            "level",
            "timestamp",
          ]);
          return HttpResponse.json({
            data: [
              {
                id: "error1",
                issue: "PROJ-123",
                title: "Database Connection Error",
                level: "error",
                timestamp: "2024-01-15T10:30:00Z",
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "level:error",
        dataset: "errors",
        fields: ["issue", "title", "level", "timestamp"],
        sort: "-timestamp",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );
    expect(result).toContain("Database Connection Error");
    expect(result).toContain("PROJ-123");
  });

  it("includes user identity in default error search fields", async () => {
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse("errors", "level:error", []),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("errors");
          expect(url.searchParams.getAll("field")).toEqual(
            expect.arrayContaining(["user.email", "user.id"]),
          );
          return HttpResponse.json({
            data: [
              {
                id: "error1",
                issue: "PROJ-123",
                title: "Database Connection Error",
                "user.email": "dev@example.com",
                "user.id": "123",
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "database errors",
        dataset: "errors",
        fields: null,
        sort: "-timestamp",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toContain("dev@example.com");
    expect(result).toContain("user.id");
  });

  it("should format object fields without [object Object] output", async () => {
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse("errors", "issue:PROJ-123", [
        "title",
        "timestamp",
        "user",
        "tags",
      ]),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("errors");
          return HttpResponse.json({
            data: [
              {
                id: "error1",
                title: "WatchdogTermination",
                timestamp: "2024-01-15T10:30:00Z",
                user: {
                  id: "user-123",
                  email: "foo@example.com",
                  ip_address: "10.0.0.1",
                },
                tags: [
                  { key: "os", value: "iOS 17" },
                  { key: "device", value: "iPhone15,3" },
                ],
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "recent errors with user data",
        dataset: "errors",
        fields: null,
        sort: "-timestamp",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toContain("email=foo@example.com");
    expect(result).toContain("os=iOS 17");
    expect(result).not.toContain("[object Object]");
  });

  it("should render geo-only users without raw user JSON in error results", async () => {
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse("errors", "issue:PROJ-123", [
        "title",
        "timestamp",
        "user",
      ]),
    );

    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () => {
        return HttpResponse.json({
          data: [
            {
              id: "error1",
              title: "Geo-only User Error",
              timestamp: "2024-01-15T10:30:00Z",
              user: {
                geo: {
                  country_code: "US",
                  region: "United States",
                },
              },
            },
          ],
        });
      }),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "recent errors with geo-only user data",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toContain("**user.geo**: US, United States");
    expect(result).not.toContain('**user**: {"geo"');
    expect(result).not.toContain("**user**:");
  });

  it("should render log user geo on a dedicated line", async () => {
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () => {
        return HttpResponse.json({
          data: [
            {
              timestamp: "2024-01-15T10:30:00Z",
              message: "User log message",
              severity: "info",
              user: {
                id: "user-123",
                geo: {
                  country_code: "US",
                  region: "United States",
                },
              },
            },
          ],
        });
      }),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        fields: ["timestamp", "message", "severity", "user"],
        dataset: "logs",
        regionUrl: null,
        projectSlug: null,
        query: "user logs",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toContain("- **user**: id=user-123");
    expect(result).toContain("- **user.geo**: US, United States");
    expect(result).not.toContain(
      "- **user**: id=user-123, geo=US, United States",
    );
  });

  it("should render span user geo on a dedicated line", async () => {
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse("spans", "span users", [
        "span.description",
        "span.duration",
        "timestamp",
        "user",
      ]),
    );

    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () => {
        return HttpResponse.json({
          data: [
            {
              id: "span1",
              "span.description": "SELECT * FROM users",
              "span.duration": 1500,
              timestamp: "2024-01-15T10:30:00Z",
              user: {
                id: "user-123",
                geo: {
                  country_code: "US",
                  region: "United States",
                },
              },
            },
          ],
        });
      }),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "spans with user geo",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(result).toContain("**user**: id=user-123");
    expect(result).toContain("**user.geo**: US, United States");
    expect(result).not.toContain(
      "**user**: id=user-123, geo=US, United States",
    );
  });

  it("should handle logs dataset queries", async () => {
    // Mock AI response for logs dataset

    // Mock the Sentry API response
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("logs"); // API now accepts "logs" directly
          return HttpResponse.json({
            data: [
              {
                id: "log1",
                timestamp: "2024-01-15T10:30:00Z",
                message: "Connection failed to database",
                severity: "error",
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "severity:error",
        dataset: "logs",
        fields: ["timestamp", "message", "severity"],
        sort: "-timestamp",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );
    expect(result).toContain("Connection failed to database");
    expect(result).toContain("🔴 [ERROR]");
    expect(result).toContain(
      "- **Log URL**: https://test-org.sentry.io/explore/logs/?project=-1&logsPinned=log1",
    );
  });

  it("does not request log IDs for aggregate logs queries", async () => {
    let eventsRequestUrl: URL | undefined;

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          eventsRequestUrl = new URL(request.url);
          return HttpResponse.json({
            data: [{ severity: "error", "count()": 3 }],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "severity:error",
        dataset: "logs",
        fields: ["severity", "count()"],
        sort: "-count()",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(eventsRequestUrl!.searchParams.getAll("field")).toEqual([
      "severity",
      "count()",
    ]);
    expect(result).not.toContain("Log URL");
  });

  it("runs explicit search params as written when Sentry accepts them", async () => {
    let eventsRequestUrl: URL | undefined;

    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse("logs", "severity:error", [
        "timestamp",
        "message",
        "severity",
      ]),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          eventsRequestUrl = new URL(request.url);
          return HttpResponse.json({
            data: [
              {
                id: "log1",
                timestamp: "2024-01-15T10:30:00Z",
                message: "Connection failed to database",
                severity: "error",
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "severity:error",
        dataset: "errors",
        fields: ["timestamp", "message", "level"],
        sort: "-timestamp",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    // Assert behavior via Sentry API inputs + tool output, not agent prompt text.
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(eventsRequestUrl).toBeDefined();
    expect(eventsRequestUrl!.searchParams.get("dataset")).toBe("errors");
    expect(eventsRequestUrl!.searchParams.get("query")).toBe("severity:error");
    expect(eventsRequestUrl!.searchParams.getAll("field")).toEqual([
      "timestamp",
      "message",
      "level",
    ]);
    expect(result).toContain("Connection failed to database");
  });

  it("sorts an equation-only request run as written by its equation", async () => {
    let eventsRequestUrl: URL | undefined;
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          eventsRequestUrl = new URL(request.url);
          return HttpResponse.json({ data: [{ id: "1" }] });
        },
      ),
    );

    await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "level:error",
        dataset: "errors",
        fields: ["equation|count() / 60"],
        sort: null,
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(eventsRequestUrl?.searchParams.get("sort")).toBe(
      "-equation|count() / 60",
    );
  });

  it("should handle API errors gracefully", async () => {
    // Mock successful AI response
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse("errors", "level:error"),
    );

    // Mock API error
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () =>
        HttpResponse.json(
          { detail: "Organization not found" },
          { status: 404 },
        ),
      ),
    );

    await expect(
      searchEvents.handler(
        {
          organizationSlug: "test-org",
          regionUrl: null,
          projectSlug: null,
          query: "any query",
          dataset: "errors",
          fields: null,
          sort: "-timestamp",
          period: "14d",
          limit: 10,
          includeExplanation: false,
        },
        {
          constraints: {
            organizationSlug: null,
            regionUrl: null,
            projectSlug: null,
          },
          accessToken: "test-token",
          userId: "1",
        },
      ),
    ).rejects.toThrow();
  });

  it("should correctly handle user agent queries", async () => {
    // Mock AI response for user agent query in spans dataset

    // Mock the Sentry API response
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("spans");
          expect(url.searchParams.get("query")).toBe(
            "has:gen_ai.tool.name AND has:user_agent.original",
          );
          expect(url.searchParams.get("sort")).toBe("-count()");
          expect(url.searchParams.get("statsPeriod")).toBe("24h");
          // Verify it's using user_agent.original, not user.id
          expect(url.searchParams.getAll("field")).toContain(
            "user_agent.original",
          );
          expect(url.searchParams.getAll("field")).toContain("count()");
          return HttpResponse.json({
            data: [
              {
                "user_agent.original":
                  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
                "count()": 150,
              },
              {
                "user_agent.original":
                  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "count()": 120,
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        query: "has:gen_ai.tool.name AND has:user_agent.original",
        dataset: "spans",
        fields: ["user_agent.original", "count()"],
        sort: "-count()",
        period: "24h",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );
    expect(result).toContain("Mozilla/5.0");
    expect(result).toContain("150");
    expect(result).toContain("120");
    // Should NOT contain user.id references
    expect(result).not.toContain("user.id");
  });

  it("should search events with direct query syntax (no agent)", async () => {
    process.env["OPENAI_API_KEY"] = "";
    process.env["ANTHROPIC_API_KEY"] = "";
    process.env["OPENROUTER_API_KEY"] = "";

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("dataset")).toBe("errors");
          expect(url.searchParams.get("query")).toBe("level:error");
          expect(url.searchParams.get("sort")).toBe("-timestamp");
          return HttpResponse.json({
            data: [
              {
                id: "error1",
                issue: "PROJ-123",
                title: "Database Error",
                level: "error",
                timestamp: "2024-01-15T10:30:00Z",
              },
            ],
          });
        },
      ),
    );

    const result = await searchEvents.handler(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        dataset: "errors",
        query: "level:error",
        fields: ["issue", "title", "level", "timestamp"],
        sort: "-timestamp",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    // Should NOT have called the AI agent
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(result).toContain("Database Error");
  });

  it("asks the agent for one suggestion after a validation failure and never runs it", async () => {
    let validateCalls = 0;

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/validate/",
        () => {
          validateCalls += 1;
          return HttpResponse.json({
            valid: false,
            projects: [],
            dataset: [],
            environment: [],
            field: [
              {
                name: "spon.duration",
                valid: false,
                attrType: null,
                error: "Unknown attribute",
              },
            ],
            query: {
              valid: false,
              error: "Invalid syntax",
              fields: [
                {
                  name: "spon.duration",
                  valid: false,
                  attrType: null,
                  error: "Unknown attribute",
                },
              ],
            },
            orderby: [],
          });
        },
      ),
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () => {
        throw new Error("searchEvents should not be called");
      }),
    );

    await expect(
      searchEvents.handler(
        {
          organizationSlug: "test-org",
          regionUrl: null,
          projectSlug: null,
          dataset: "spans",
          query: "spon.duration:>100",
          fields: ["spon.duration"],
          sort: "-spon.duration",
          period: "24h",
          limit: 10,
          includeExplanation: false,
        },
        {
          constraints: {
            organizationSlug: null,
            regionUrl: null,
            projectSlug: null,
          },
          accessToken: "test-token",
          userId: "1",
        },
      ),
    ).rejects.toThrow(/Search validation failed/);

    // Only the caller's request is validated; the suggestion never runs.
    expect(validateCalls).toBe(1);
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
  });

  it("rejects agent rewrites that downgrade structured filters to message full-text", async () => {
    // Tweet failure mode: agent rewrites conv_id:X -> message:"*X*". Keep the
    // structured filter and fail validation honestly instead of lucky hits.
    const validatedQueries: string[] = [];

    mockGenerateText.mockResolvedValue(
      mockAIResponse(
        "logs",
        'message:"*ZYGC-86ZR*"',
        ["timestamp", "message", "trace"],
        undefined,
        "-timestamp",
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/validate/",
        ({ request }) => {
          const url = new URL(request.url);
          validatedQueries.push(url.searchParams.get("query") ?? "");
          return HttpResponse.json({
            valid: false,
            projects: [],
            dataset: [],
            environment: [],
            field: [],
            query: {
              valid: false,
              error: null,
              fields: [
                {
                  name: "conv_id",
                  valid: false,
                  attrType: null,
                  error: "Unknown attribute",
                },
              ],
            },
            orderby: [],
          });
        },
      ),
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () => {
        throw new Error("searchEvents should not be called on downgrade");
      }),
    );

    await expect(
      searchEvents.handler(
        {
          organizationSlug: "test-org",
          regionUrl: null,
          projectSlug: null,
          dataset: "logs",
          query: "conv_id:ZYGC-86ZR",
          fields: null,
          sort: null,
          period: "24h",
          limit: 10,
          includeExplanation: false,
        },
        {
          constraints: {
            organizationSlug: null,
            regionUrl: null,
            projectSlug: null,
          },
          accessToken: "test-token",
          userId: "1",
        },
      ),
    ).rejects.toThrow(/Search validation failed/);

    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    // Final validation must keep the structured filter, not the message rewrite.
    expect(validatedQueries.at(-1)).toBe("conv_id:ZYGC-86ZR");
    expect(validatedQueries.at(-1)).not.toContain("message:");
  });

  it("runs a mixed error query as written and only suggests a fix when nothing matched", async () => {
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse(
        "errors",
        "environment:production",
        ["issue", "title", "timestamp", "server_name"],
        undefined,
        "-timestamp",
      ),
    );
    const queries: Array<string | null> = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          queries.push(new URL(request.url).searchParams.get("query"));
          return HttpResponse.json({ data: [] });
        },
      ),
    );

    const result = await runSearchEvents(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        dataset: "errors",
        query:
          "production errors on server_name:web-1 timestamp:>=2026-01-01T00:00:00",
        period: "14d",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(queries).toEqual([
      "production errors on server_name:web-1 timestamp:>=2026-01-01T00:00:00",
    ]);
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).toContain(
      "Nothing matched the request as written. Suggested request, not run: query `environment:production`",
    );
  });

  it("rejects partial full-text downgrades when a duplicate structured key remains", async () => {
    // Set-based key comparison would miss this: custom remains present after
    // custom:foo is dropped into message full-text.
    const validatedQueries: string[] = [];

    mockGenerateText.mockResolvedValue(
      mockAIResponse(
        "logs",
        'custom:bar message:"*foo*"',
        ["timestamp", "message", "trace"],
        undefined,
        "-timestamp",
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/validate/",
        ({ request }) => {
          const url = new URL(request.url);
          validatedQueries.push(url.searchParams.get("query") ?? "");
          return HttpResponse.json({
            valid: false,
            projects: [],
            dataset: [],
            environment: [],
            field: [],
            query: {
              valid: false,
              error: null,
              fields: [
                {
                  name: "custom",
                  valid: false,
                  attrType: null,
                  error: "Unknown attribute",
                },
              ],
            },
            orderby: [],
          });
        },
      ),
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () => {
        throw new Error("searchEvents should not be called on downgrade");
      }),
    );

    await expect(
      searchEvents.handler(
        {
          organizationSlug: "test-org",
          regionUrl: null,
          projectSlug: null,
          dataset: "logs",
          query: "custom:foo custom:bar",
          fields: null,
          sort: null,
          period: "24h",
          limit: 10,
          includeExplanation: false,
        },
        {
          constraints: {
            organizationSlug: null,
            regionUrl: null,
            projectSlug: null,
          },
          accessToken: "test-token",
          userId: "1",
        },
      ),
    ).rejects.toThrow(/Search validation failed/);

    expect(mockGenerateText).toHaveBeenCalledTimes(1);
    expect(validatedQueries.at(-1)).toBe("custom:foo custom:bar");
    expect(validatedQueries.at(-1)).not.toContain("message:");
  });

  it("suggests a fix for an unknown attribute after Sentry rejects the query, without running it", async () => {
    // The query runs as written. Only Sentry's rejection of the typo sends it
    // to the agent, whose fix is shown to the caller and never runs.
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse(
        "errors",
        "error.type:TimeoutError",
        ["issue", "title", "error.type", "timestamp"],
        undefined,
        "-timestamp",
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/validate/",
        ({ request }) =>
          new URL(request.url).searchParams.get("query")?.includes("eror.type")
            ? HttpResponse.json({
                ...validEventsValidationResponse,
                valid: false,
                query: {
                  valid: false,
                  error: null,
                  fields: [
                    {
                      name: "eror.type",
                      valid: false,
                      attrType: null,
                      error: "Unknown attribute",
                    },
                  ],
                },
              })
            : HttpResponse.json(validEventsValidationResponse),
      ),
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () => {
        throw new Error("searchEvents should not be called");
      }),
    );

    await expect(
      searchEvents.handler(
        {
          organizationSlug: "test-org",
          regionUrl: null,
          projectSlug: null,
          dataset: "errors",
          query: "eror.type:TimeoutError",
          fields: null,
          sort: null,
          period: "24h",
          limit: 10,
          includeExplanation: false,
        },
        {
          constraints: {
            organizationSlug: null,
            regionUrl: null,
            projectSlug: null,
          },
          accessToken: "test-token",
          userId: "1",
        },
      ),
    ).rejects.toThrow(
      /Suggested request, not run: query `error\.type:TimeoutError`/,
    );

    expect(mockGenerateText).toHaveBeenCalledTimes(1);
  });

  describe("with regex log queries", () => {
    const regexSearchParams = {
      organizationSlug: "test-org",
      regionUrl: null,
      projectSlug: null,
      dataset: "logs" as const,
      fields: null,
      sort: null,
      period: "24h",
      limit: 10,
      includeExplanation: false,
    };
    const regexSearchContext = {
      constraints: {
        organizationSlug: null,
        regionUrl: null,
        projectSlug: null,
      },
      accessToken: "test-token",
      userId: "1",
    };

    const captureEventsQueries = () => {
      const queries: Array<string | null> = [];
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/test-org/events/",
          ({ request }) => {
            queries.push(new URL(request.url).searchParams.get("query"));
            return HttpResponse.json({
              data: [{ id: "log1", message: "Timeout after 5ms" }],
            });
          },
        ),
      );
      return queries;
    };

    it("runs a regex-only query as written without the agent when fields and sort are explicit", async () => {
      const queries = captureEventsQueries();

      await searchEvents.handler(
        {
          ...regexSearchParams,
          query: "message://^Timeout after \\d+ms//",
          fields: ["timestamp", "message"],
          sort: "-timestamp",
        },
        regexSearchContext,
      );

      expect(mockGenerateText).not.toHaveBeenCalled();
      expect(queries).toEqual(["message://^Timeout after \\d+ms//"]);
    });

    it("runs a regex-only query as written without the agent when fields and sort are omitted", async () => {
      mockGenerateText.mockResolvedValueOnce(
        mockAIResponse("logs", 'message:"*Timeout after*"'),
      );
      const queries = captureEventsQueries();

      await searchEvents.handler(
        { ...regexSearchParams, query: "message://^Timeout after \\d+ms//" },
        regexSearchContext,
      );

      expect(mockGenerateText).not.toHaveBeenCalled();
      expect(queries).toEqual(["message://^Timeout after \\d+ms//"]);
    });
  });

  it("suggests a fix that changes only the fields and sort", async () => {
    const validatedFields: string[][] = [];

    mockGenerateText.mockResolvedValue(
      mockAIResponse(
        "spans",
        "span.op:db",
        ["span.duration"],
        undefined,
        "-span.duration",
      ),
    );

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/validate/",
        ({ request }) => {
          const fields = new URL(request.url).searchParams.getAll("field");
          validatedFields.push(fields);
          const valid = !fields.includes("spon.duration");
          return HttpResponse.json({
            valid,
            projects: [],
            dataset: [],
            environment: [],
            field: valid
              ? []
              : [
                  {
                    name: "spon.duration",
                    valid: false,
                    attrType: null,
                    error: "Unknown attribute",
                  },
                ],
            query: { valid: true, error: null, fields: [] },
            orderby: [],
          });
        },
      ),
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () => {
        throw new Error("searchEvents should not be called");
      }),
    );

    await expect(
      searchEvents.handler(
        {
          organizationSlug: "test-org",
          regionUrl: null,
          projectSlug: null,
          dataset: "spans",
          query: "span.op:db",
          fields: ["spon.duration"],
          sort: "-spon.duration",
          period: "24h",
          limit: 10,
          includeExplanation: false,
        },
        {
          constraints: {
            organizationSlug: null,
            regionUrl: null,
            projectSlug: null,
          },
          accessToken: "test-token",
          userId: "1",
        },
      ),
    ).rejects.toThrow(
      "Suggested request, not run: fields `span.duration`, sort `-span.duration`.",
    );

    expect(validatedFields).toEqual([["spon.duration"]]);
  });

  it.each([
    ["the same query", "tags[missing]:true"],
    ["an empty query", ""],
  ])(
    "reports only the rejection when the suggestion is %s",
    async (_, repaired) => {
      let validateCalls = 0;

      mockGenerateText.mockResolvedValue(
        mockAIResponse("spans", repaired, [], undefined, "-timestamp"),
      );

      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/test-org/events/validate/",
          () => {
            validateCalls += 1;
            return HttpResponse.json({
              valid: false,
              projects: [],
              dataset: [],
              environment: [],
              field: [],
              query: {
                valid: false,
                error: "Invalid syntax",
                fields: [
                  {
                    name: "tags[missing]",
                    valid: false,
                    attrType: null,
                    error: "Unknown attribute",
                  },
                ],
              },
              orderby: [],
            });
          },
        ),
        http.get(
          "https://sentry.io/api/0/organizations/test-org/events/",
          () => {
            throw new Error("searchEvents should not be called");
          },
        ),
      );

      await expect(
        searchEvents.handler(
          {
            organizationSlug: "test-org",
            regionUrl: null,
            projectSlug: null,
            dataset: "spans",
            query: "tags[missing]:true",
            fields: null,
            sort: null,
            period: "24h",
            limit: 10,
            includeExplanation: false,
          },
          {
            constraints: {
              organizationSlug: null,
              regionUrl: null,
              projectSlug: null,
            },
            accessToken: "test-token",
            userId: "1",
          },
        ),
      ).rejects.toThrow(
        /^(?![\s\S]*Suggested request)Search validation failed/,
      );

      expect(validateCalls).toBe(1);
      expect(mockGenerateText).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects search immediately when validation fails without an agent provider", async () => {
    process.env["OPENAI_API_KEY"] = "";
    process.env["ANTHROPIC_API_KEY"] = "";
    process.env["OPENROUTER_API_KEY"] = "";

    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/validate/",
        () =>
          HttpResponse.json({
            valid: false,
            projects: [],
            dataset: [],
            environment: [],
            field: [
              {
                name: "spon.duration",
                valid: false,
                attrType: null,
                error: "Unknown attribute",
              },
            ],
            query: {
              valid: false,
              error: "Invalid syntax",
              fields: [
                {
                  name: "spon.duration",
                  valid: false,
                  attrType: null,
                  error: "Unknown attribute",
                },
              ],
            },
            orderby: [],
          }),
      ),
      http.get("https://sentry.io/api/0/organizations/test-org/events/", () => {
        throw new Error("searchEvents should not be called");
      }),
    );

    await expect(
      searchEvents.handler(
        {
          organizationSlug: "test-org",
          regionUrl: null,
          projectSlug: null,
          dataset: "spans",
          query: "spon.duration:>100",
          fields: ["spon.duration"],
          sort: "-spon.duration",
          period: "24h",
          limit: 10,
          includeExplanation: false,
        },
        {
          constraints: {
            organizationSlug: null,
            regionUrl: null,
            projectSlug: null,
          },
          accessToken: "test-token",
          userId: "1",
        },
      ),
    ).rejects.toThrow(/Search validation failed:/);

    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  describe("field recovery hints", () => {
    const context = {
      constraints: {
        organizationSlug: null,
        regionUrl: null,
        projectSlug: null,
      },
      accessToken: "test-token",
      userId: "1",
    };
    const baseParams = {
      organizationSlug: "test-org",
      regionUrl: null,
      projectSlug: null,
      period: "24h",
      limit: 10,
      includeExplanation: false,
    };

    beforeEach(() => {
      process.env["OPENAI_API_KEY"] = "";
    });

    it("explains a rejected log timestamp aggregate", async () => {
      const error =
        "timestamp is invalid for parameter 1 in max. Its a string type field, but it must be one of these types: {'number'}";
      mswServer.use(
        http.get(
          "https://sentry.io/api/0/organizations/test-org/events/validate/",
          () =>
            HttpResponse.json({
              ...validEventsValidationResponse,
              valid: false,
              field: [
                { name: "max(timestamp)", valid: false, attrType: null, error },
              ],
            }),
        ),
      );

      const result = searchEvents.handler(
        {
          ...baseParams,
          dataset: "logs",
          query: "severity:error",
          fields: ["severity", "max(timestamp)"],
          sort: "-max(timestamp)",
        },
        context,
      );

      await expect(result).rejects.toThrow(UserInputError);
      await expect(result).rejects.toThrow(error);
      await expect(result).rejects.toThrow(
        "Use `min(timestamp_precise)` or `max(timestamp_precise)`",
      );
    });

    it.each([
      {
        detail: "first_seen is not a valid function",
        fields: ["issue", "count()", "first_seen()"],
        sort: "-count()",
        hint: "Use `min(timestamp)` for the first occurrence",
      },
      {
        detail: "Cannot sort by a field that is not selected.",
        fields: ["issue", "count()"],
        sort: "issue",
        hint: "Sort by an aggregate such as `-count()`, or by `issue.id`.",
      },
    ])("explains the errors API rejection: $detail", async (testCase) => {
      mswServer.use(
        http.get("https://sentry.io/api/0/organizations/test-org/events/", () =>
          HttpResponse.json({ detail: testCase.detail }, { status: 400 }),
        ),
      );

      const result = searchEvents.handler(
        {
          ...baseParams,
          dataset: "errors",
          query: "level:error",
          fields: testCase.fields,
          sort: testCase.sort,
        },
        context,
      );

      await expect(result).rejects.toThrow(UserInputError);
      await expect(result).rejects.toThrow(
        `API error (400): ${testCase.detail}`,
      );
      await expect(result).rejects.toThrow(testCase.hint);
    });

    it("keeps the API error when the request did not send the rejected expression", async () => {
      mswServer.use(
        http.get("https://sentry.io/api/0/organizations/test-org/events/", () =>
          HttpResponse.json(
            { detail: "first_seen is not a valid function" },
            { status: 400 },
          ),
        ),
      );

      const result = searchEvents.handler(
        {
          ...baseParams,
          dataset: "errors",
          query: "level:error",
          fields: ["issue", "count()"],
          sort: "-count()",
        },
        context,
      );

      await expect(result).rejects.toThrow(ApiValidationError);
    });
  });

  it("never switches the caller's dataset", async () => {
    mockGenerateText.mockResolvedValueOnce(
      mockAIResponse("logs", "level:error"),
    );
    const requestedDatasets: Array<string | null> = [];
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          requestedDatasets.push(
            new URL(request.url).searchParams.get("dataset"),
          );
          return HttpResponse.json({ data: [] });
        },
      ),
    );

    await runSearchEvents(
      {
        organizationSlug: "test-org",
        regionUrl: null,
        projectSlug: null,
        dataset: "errors",
        query: "how many errors today",
        limit: 10,
        includeExplanation: false,
      },
      {
        constraints: {
          organizationSlug: null,
          regionUrl: null,
          projectSlug: null,
        },
        accessToken: "test-token",
        userId: "1",
      },
    );

    expect(requestedDatasets).toEqual(["errors"]);
    expect(JSON.stringify(mockGenerateText.mock.calls[0])).toContain(
      "The dataset is fixed to errors",
    );
  });
});
