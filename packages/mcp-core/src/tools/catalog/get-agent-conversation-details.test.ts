import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { mswServer } from "@sentry/mcp-server-mocks";
import getAIConversationDetails from "./get-agent-conversation-details";
import getSentryResource from "./get-sentry-resource";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";

const baseContext = {
  constraints: {},
  accessToken: "access-token",
  userId: "1",
};

type ConversationDetailsForTest = {
  timeline: Array<{
    type: string;
    spanId: string;
    traceId: string;
    genAi?: Record<string, unknown>;
  }>;
  spanSummaries: Array<{
    spanId: string;
    traceId: string;
    spanOp?: string;
    spanDescription?: string;
    transaction?: string;
    genAi?: Record<string, unknown>;
  }>;
} & Record<string, unknown>;

const conversationSpans: Array<Record<string, unknown>> = [
  {
    "gen_ai.conversation.id": "conv-123",
    parent_span: null,
    "precise.finish_ts": 1713805401.5,
    "precise.start_ts": 1713805400,
    project: "mcp-server",
    "project.id": 4509109107622913,
    "span.name": "gen_ai.chat",
    "span.op": "gen_ai.chat",
    "span.description": "chat completion",
    "span.status": "ok",
    span_id: "1111111111111111",
    trace: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    transaction: "POST /api/internal/agent/continue",
    "gen_ai.operation.type": "ai_client",
    "gen_ai.input.messages": JSON.stringify([
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: "What failed in production?" },
    ]),
    "gen_ai.output.messages": JSON.stringify([
      { role: "assistant", content: "The checkout worker is timing out." },
    ]),
    "gen_ai.system_instructions": "Respond with concise diagnostics.",
    "gen_ai.cost.total_tokens": 42,
    "gen_ai.request.model": "gpt-5-mini",
    "gen_ai.response.model": "gpt-5-mini-2026-05-01",
    "gen_ai.usage.total_tokens": 42,
    "gen_ai.agent.name": "triage-agent",
    "user.email": "dev@example.com",
  },
  {
    "gen_ai.conversation.id": "conv-123",
    parent_span: "1111111111111111",
    "precise.finish_ts": 1713805402,
    "precise.start_ts": 1713805401.7,
    project: "mcp-server",
    "project.id": 4509109107622913,
    "span.name": "gen_ai.execute_tool",
    "span.op": "gen_ai.execute_tool",
    "span.description": "search_events",
    "span.status": "ok",
    span_id: "2222222222222222",
    trace: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    transaction: "POST /api/internal/agent/continue",
    "gen_ai.operation.type": "tool",
    "gen_ai.tool.name": "search_events",
    "gen_ai.tool.call.arguments": JSON.stringify({
      query: "level:error",
    }),
    "gen_ai.tool.input": JSON.stringify({ organizationSlug: "test-org" }),
  },
  {
    "gen_ai.conversation.id": "conv-123",
    parent_span: null,
    "precise.finish_ts": 1713805405,
    "precise.start_ts": 1713805404,
    project: "mcp-server",
    "project.id": 4509109107622913,
    "span.name": "gen_ai.chat",
    "span.op": "gen_ai.chat",
    "span.description": "chat completion",
    "span.status": "ok",
    span_id: "3333333333333333",
    trace: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "gen_ai.operation.type": "ai_client",
    "gen_ai.input.messages": JSON.stringify([
      { role: "user", content: "Can you inspect the failing event?" },
    ]),
    "gen_ai.response.text": "I found the timeout stack trace.",
    "gen_ai.usage.total_tokens": 58,
  },
];

function mockConversationEndpoint(
  org = "test-org",
  conversationId = "conv-123",
  spans = conversationSpans,
  title: string | null = null,
) {
  mswServer.use(
    http.get(
      `https://sentry.io/api/0/organizations/${org}/agents/conversations/${conversationId}/`,
      ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get("statsPeriod")).toBe("30d");
        expect(url.searchParams.get("per_page")).toBe("1000");
        expect(url.searchParams.get("project")).toBe("-1");
        return HttpResponse.json({ conversationId, title, spans });
      },
    ),
  );
}

type TranscriptPageForTest = {
  number: number;
  totalPages: number;
  totalEvents: number;
  eventCount: number;
  remainingEvents: number;
  spanSummaryCount: number;
  remainingSpanSummaries: number;
  nextCursor: string | null;
  previousCursor: string | null;
};

type PagedConversationDetailsForTest = ConversationDetailsForTest & {
  page: TranscriptPageForTest;
};

async function readPage(
  params: Parameters<typeof getAIConversationDetails.handler>[0],
): Promise<PagedConversationDetailsForTest> {
  const result = await getAIConversationDetails.handler(params, baseContext);
  return getStructuredContent<PagedConversationDetailsForTest>(result);
}

/** Follows `page.nextCursor` and joins every page's timeline and span summaries. */
async function readAllPages(
  params: Parameters<typeof getAIConversationDetails.handler>[0],
): Promise<ConversationDetailsForTest> {
  let page = await readPage(params);
  const timeline = [...page.timeline];
  const spanSummaries = [...page.spanSummaries];
  while (page.page.nextCursor) {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's cursor
    page = await readPage({ ...params, cursor: page.page.nextCursor });
    timeline.push(...page.timeline);
    spanSummaries.push(...page.spanSummaries);
  }
  return { ...page, timeline, spanSummaries };
}

describe("get_agent_conversation_details", () => {
  it("returns structured conversation details", async () => {
    mockConversationEndpoint(
      "test-org",
      "conv-123",
      conversationSpans,
      "Checkout worker timeouts",
    );

    const result = await getAIConversationDetails.handler(
      {
        organizationSlug: "test-org",
        conversationId: "conv-123",
      },
      baseContext,
    );

    assertStructuredOnlyResult(result);
    const structuredContent =
      getStructuredContent<ConversationDetailsForTest>(result);
    expect(structuredContent).not.toHaveProperty("focusedSpanId");
    expect(structuredContent).not.toHaveProperty("focusedSpanPresent");
    expect(structuredContent).not.toHaveProperty("messages");
    expect(structuredContent).not.toHaveProperty("spanIds");
    expect(structuredContent["title"]).toBe("Checkout worker timeouts");
    expect(structuredContent.timeline[0]?.genAi).toMatchObject({
      operationType: "ai_client",
      requestModel: "gpt-5-mini",
      responseModel: "gpt-5-mini-2026-05-01",
      usageTotalTokens: 42,
      costTotalTokens: 42,
      agentName: "triage-agent",
    });
    expect(structuredContent.timeline[2]?.genAi).toMatchObject({
      operationType: "tool",
    });
    expect(structuredContent.timeline[2]?.genAi).not.toHaveProperty("toolName");
    expect(structuredContent.timeline[2]?.genAi).not.toHaveProperty(
      "toolCallArguments",
    );
    expect(structuredContent.timeline[2]?.genAi).not.toHaveProperty(
      "toolInput",
    );
    expect(structuredContent.spanSummaries[0]).toMatchObject({
      spanId: "1111111111111111",
      spanOp: "gen_ai.chat",
      spanDescription: "chat completion",
      transaction: "POST /api/internal/agent/continue",
      genAi: expect.objectContaining({
        operationType: "ai_client",
        inputMessages: JSON.stringify([
          { role: "system", content: "You are a helpful assistant." },
          { role: "user", content: "What failed in production?" },
        ]),
        outputMessages: JSON.stringify([
          {
            role: "assistant",
            content: "The checkout worker is timing out.",
          },
        ]),
      }),
    });
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "aiCallCount": 2,
        "conversationId": "conv-123",
        "endTimestamp": 1713805405000,
        "errors": 0,
        "kind": "conversation",
        "lookupWindow": {
          "statsPeriod": "30d",
        },
        "messageCount": 4,
        "organizationSlug": "test-org",
        "page": {
          "eventCount": 5,
          "nextCursor": null,
          "number": 1,
          "previousCursor": null,
          "remainingEvents": 0,
          "remainingSpanSummaries": 0,
          "spanSummaryCount": 3,
          "totalEvents": 5,
          "totalPages": 1,
        },
        "projects": [
          "mcp-server",
        ],
        "spanCount": 3,
        "spanSummaries": [
          {
            "durationMs": 1500,
            "genAi": {
              "agentName": "triage-agent",
              "costTotalTokens": 42,
              "inputMessages": "[{"role":"system","content":"You are a helpful assistant."},{"role":"user","content":"What failed in production?"}]",
              "operationType": "ai_client",
              "outputMessages": "[{"role":"assistant","content":"The checkout worker is timing out."}]",
              "requestModel": "gpt-5-mini",
              "responseModel": "gpt-5-mini-2026-05-01",
              "systemInstructions": "Respond with concise diagnostics.",
              "usageTotalTokens": 42,
            },
            "parentSpanId": null,
            "project": "mcp-server",
            "projectId": 4509109107622913,
            "spanDescription": "chat completion",
            "spanId": "1111111111111111",
            "spanName": "gen_ai.chat",
            "spanOp": "gen_ai.chat",
            "spanStatus": "ok",
            "timestamp": 1713805400000,
            "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "transaction": "POST /api/internal/agent/continue",
          },
          {
            "durationMs": 300,
            "genAi": {
              "operationType": "tool",
              "toolName": "search_events",
            },
            "parentSpanId": "1111111111111111",
            "project": "mcp-server",
            "projectId": 4509109107622913,
            "spanDescription": "search_events",
            "spanId": "2222222222222222",
            "spanName": "gen_ai.execute_tool",
            "spanOp": "gen_ai.execute_tool",
            "spanStatus": "ok",
            "timestamp": 1713805401700,
            "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "transaction": "POST /api/internal/agent/continue",
          },
          {
            "durationMs": 1000,
            "genAi": {
              "inputMessages": "[{"role":"user","content":"Can you inspect the failing event?"}]",
              "operationType": "ai_client",
              "responseText": "I found the timeout stack trace.",
              "usageTotalTokens": 58,
            },
            "parentSpanId": null,
            "project": "mcp-server",
            "projectId": 4509109107622913,
            "spanDescription": "chat completion",
            "spanId": "3333333333333333",
            "spanName": "gen_ai.chat",
            "spanOp": "gen_ai.chat",
            "spanStatus": "ok",
            "timestamp": 1713805404000,
            "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          },
        ],
        "startTimestamp": 1713805400000,
        "timeline": [
          {
            "content": "What failed in production?",
            "genAi": {
              "agentName": "triage-agent",
              "costTotalTokens": 42,
              "operationType": "ai_client",
              "requestModel": "gpt-5-mini",
              "responseModel": "gpt-5-mini-2026-05-01",
              "usageTotalTokens": 42,
            },
            "role": "user",
            "spanId": "1111111111111111",
            "timestamp": 1713805400000,
            "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "type": "message",
            "userEmail": "dev@example.com",
          },
          {
            "content": "The checkout worker is timing out.",
            "genAi": {
              "agentName": "triage-agent",
              "costTotalTokens": 42,
              "operationType": "ai_client",
              "requestModel": "gpt-5-mini",
              "responseModel": "gpt-5-mini-2026-05-01",
              "usageTotalTokens": 42,
            },
            "metadata": {
              "agentName": "triage-agent",
              "durationMs": 1500,
              "model": "gpt-5-mini-2026-05-01",
              "status": "ok",
              "totalTokens": 42,
            },
            "role": "assistant",
            "spanId": "1111111111111111",
            "timestamp": 1713805401500,
            "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "type": "message",
          },
          {
            "arguments": "{"query":"level:error"}",
            "durationMs": 300,
            "genAi": {
              "operationType": "tool",
            },
            "input": "{"organizationSlug":"test-org"}",
            "name": "search_events",
            "spanId": "2222222222222222",
            "status": "ok",
            "timestamp": 1713805401700,
            "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "type": "tool_call",
          },
          {
            "content": "Can you inspect the failing event?",
            "genAi": {
              "operationType": "ai_client",
              "usageTotalTokens": 58,
            },
            "role": "user",
            "spanId": "3333333333333333",
            "timestamp": 1713805404000,
            "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "type": "message",
          },
          {
            "content": "I found the timeout stack trace.",
            "genAi": {
              "operationType": "ai_client",
              "usageTotalTokens": 58,
            },
            "metadata": {
              "durationMs": 1000,
              "status": "ok",
              "totalTokens": 58,
            },
            "role": "assistant",
            "spanId": "3333333333333333",
            "timestamp": 1713805405000,
            "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "type": "message",
          },
        ],
        "title": "Checkout worker timeouts",
        "toolCallCount": 1,
        "totalTokens": 100,
        "traceIds": [
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ],
        "url": "https://test-org.sentry.io/explore/conversations/conv-123/",
      }
    `);
  });

  it("omits userEmail from user messages when span has no user.email or null user.email", async () => {
    const spansWithoutEmail = conversationSpans.map((span) => {
      const { "user.email": _userEmail, ...rest } = span;
      if ("user.email" in span) {
        return { ...rest, "user.email": null };
      }
      return rest;
    });
    mockConversationEndpoint("test-org", "conv-123", spansWithoutEmail);

    const result = await getAIConversationDetails.handler(
      {
        organizationSlug: "test-org",
        conversationId: "conv-123",
      },
      baseContext,
    );

    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent<{
      timeline: Array<{ type: string; role?: string; userEmail?: string }>;
    }>(result);
    const userMessages = structuredContent.timeline.filter(
      (event) => event.type === "message" && event.role === "user",
    );
    expect(userMessages).toHaveLength(2);
    for (const message of userMessages) {
      expect(message).not.toHaveProperty("userEmail");
    }
  });

  it("previews long content once per span and returns a span in full by span ID", async () => {
    const longValue = "x".repeat(4100);
    mockConversationEndpoint("test-org", "conv-large-attrs", [
      {
        ...conversationSpans[0],
        "gen_ai.conversation.id": "conv-large-attrs",
        span_id: "large-ai-1",
        "gen_ai.input.messages": longValue,
      },
      {
        ...conversationSpans[1],
        "gen_ai.conversation.id": "conv-large-attrs",
        span_id: "large-tool-1",
        "gen_ai.tool.call.arguments": longValue,
        "gen_ai.tool.input": longValue,
      },
    ]);

    const previews = await readPage({
      organizationSlug: "test-org",
      conversationId: "conv-large-attrs",
    });
    const [userMessage, assistantMessage, toolCall] = previews.timeline;
    expect(userMessage).toMatchObject({
      type: "message",
      spanId: "large-ai-1",
      content: `${"x".repeat(1000)}… (+3100 chars)`,
    });
    // The raw payloads live once, in the span summary.
    expect(userMessage?.genAi).not.toHaveProperty("inputMessages");
    expect(assistantMessage?.genAi).not.toHaveProperty("outputMessages");
    expect(toolCall).toMatchObject({
      type: "tool_call",
      spanId: "large-tool-1",
      arguments: `${"x".repeat(1000)}… (+3100 chars)`,
      input: `${"x".repeat(1000)}… (+3100 chars)`,
    });
    const [aiSummary, toolSummary] = previews.spanSummaries;
    expect(aiSummary?.genAi).toMatchObject({
      inputMessages: `${"x".repeat(500)}… (+3600 chars)`,
      truncatedFields: ["inputMessages"],
    });
    expect(toolSummary?.genAi).not.toHaveProperty("toolCallArguments");
    expect(toolSummary?.genAi).not.toHaveProperty("toolInput");
    expect(previews["notes"]).toEqual([
      "Content ending in `… (+N chars)` is a preview. Pass a step's `spanId` for its full content, such as `large-ai-1`.",
    ]);

    const full = await readPage({
      organizationSlug: "test-org",
      conversationId: "conv-large-attrs",
      spanId: "large-tool-1",
    });
    expect(
      full.timeline.find((event) => event.spanId === "large-tool-1"),
    ).toMatchObject({ arguments: longValue, input: longValue });
    // Other spans on the page stay previews.
    expect(full.timeline[0]).toMatchObject({
      content: `${"x".repeat(1000)}… (+3100 chars)`,
    });
    expect(full["notes"]).toEqual([
      "Content ending in `… (+N chars)` is a preview. Pass a step's `spanId` for its full content, such as `large-ai-1`.",
    ]);
    expect(full.page).toEqual(previews.page);

    const fullAi = await readPage({
      organizationSlug: "test-org",
      conversationId: "conv-large-attrs",
      spanId: "large-ai-1",
    });
    expect(fullAi.timeline[0]).toMatchObject({ content: longValue });
    expect(fullAi.spanSummaries[0]?.genAi).toMatchObject({
      inputMessages: longValue,
    });
    expect(fullAi.spanSummaries[0]?.genAi).not.toHaveProperty(
      "truncatedFields",
    );
  });

  it("omits empty GenAI projections from span summaries", async () => {
    mockConversationEndpoint("test-org", "conv-no-gen-ai-attrs", [
      {
        "gen_ai.conversation.id": "conv-no-gen-ai-attrs",
        parent_span: null,
        "precise.finish_ts": 1713805401,
        "precise.start_ts": 1713805400,
        project: "mcp-server",
        "project.id": 4509109107622913,
        span_id: "no-gen-ai-attrs-1",
        trace: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
    ]);

    const result = await getAIConversationDetails.handler(
      {
        organizationSlug: "test-org",
        conversationId: "conv-no-gen-ai-attrs",
      },
      baseContext,
    );

    const structuredContent =
      getStructuredContent<ConversationDetailsForTest>(result);
    expect(structuredContent.timeline).toEqual([]);
    expect(structuredContent.spanSummaries[0]).toMatchObject({
      spanId: "no-gen-ai-attrs-1",
      traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    expect(structuredContent.spanSummaries[0]).not.toHaveProperty("genAi");
  });

  it("resolves an Explore conversation URL through get_sentry_resource", async () => {
    mockConversationEndpoint("sentry-mcp-evals");

    const result = await getSentryResource.handler(
      {
        url: "https://sentry-mcp-evals.sentry.io/explore/conversations/conv-123/",
      },
      baseContext,
    );

    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(structuredContent["conversationId"]).toBe("conv-123");
    expect(structuredContent["timeline"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "message",
          role: "assistant",
          content: "The checkout worker is timing out.",
        }),
      ]),
    );
  });

  it("preserves scoped query parameters from conversation URLs", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/agents/conversations/conv-123/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("statsPeriod")).toBeNull();
          expect(url.searchParams.get("start")).toBe(
            "2026-05-23T00:23:27.667Z",
          );
          expect(url.searchParams.get("end")).toBe("2026-05-23T02:34:56.137Z");
          expect(url.searchParams.get("project")).toBe("4510944073809921");
          return HttpResponse.json({
            conversationId: "conv-123",
            title: null,
            spans: conversationSpans,
          });
        },
      ),
    );

    const result = await getSentryResource.handler(
      {
        url: "https://sentry-mcp-evals.sentry.io/explore/conversations/conv-123/?start=2026-05-23T00:23:27.667Z&end=2026-05-23T02:34:56.137Z&project=4510944073809921&spanId=1111111111111111",
      },
      baseContext,
    );

    const structuredContent = getStructuredContent(result);
    expect(structuredContent).toMatchObject({
      conversationId: "conv-123",
      aiCallCount: 2,
      traceIds: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
    });
  });

  it("describes explicit lookup windows when no spans are found", async () => {
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/sentry-mcp-evals/agents/conversations/conv-empty/",
        ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get("statsPeriod")).toBeNull();
          expect(url.searchParams.get("start")).toBe(
            "2026-05-23T00:23:27.667Z",
          );
          expect(url.searchParams.get("end")).toBe("2026-05-23T02:34:56.137Z");
          return HttpResponse.json({
            conversationId: "conv-empty",
            title: null,
            spans: [],
          });
        },
      ),
    );

    const result = await getAIConversationDetails.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        conversationId: "conv-empty",
        start: "2026-05-23T00:23:27.667Z",
        end: "2026-05-23T02:34:56.137Z",
      },
      baseContext,
    );

    assertStructuredOnlyResult(result);
    expect(getStructuredContent(result)).toMatchObject({
      conversationId: "conv-empty",
      title: null,
      lookupWindow: {
        start: "2026-05-23T00:23:27.667Z",
        end: "2026-05-23T02:34:56.137Z",
      },
      startTimestamp: null,
      endTimestamp: null,
      spanCount: 0,
      aiCallCount: 0,
      messageCount: 0,
      toolCallCount: 0,
      timeline: [],
    });
  });

  it("rejects partial absolute time ranges", async () => {
    await expect(
      getAIConversationDetails.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          conversationId: "conv-123",
          start: "2026-05-23T00:23:27.667Z",
        },
        baseContext,
      ),
    ).rejects.toThrow(
      "Both start and end parameters must be provided together for absolute time ranges.",
    );
  });

  it("preserves repeated messages and their distinct tool calls", async () => {
    mockConversationEndpoint("test-org", "conv-repeat", [
      {
        ...conversationSpans[0],
        "gen_ai.conversation.id": "conv-repeat",
        "precise.start_ts": 1713805400,
        "precise.finish_ts": 1713805401,
        span_id: "repeat-ai-1",
        "gen_ai.input.messages": JSON.stringify([
          { role: "user", content: "try again" },
        ]),
        "gen_ai.output.messages": JSON.stringify([
          { role: "assistant", content: "I will retry that." },
        ]),
      },
      {
        ...conversationSpans[1],
        "gen_ai.conversation.id": "conv-repeat",
        "precise.start_ts": 1713805402,
        "precise.finish_ts": 1713805403,
        span_id: "repeat-tool-1",
        "gen_ai.tool.name": "search_events",
      },
      {
        ...conversationSpans[0],
        "gen_ai.conversation.id": "conv-repeat",
        "precise.start_ts": 1713805404,
        "precise.finish_ts": 1713805405,
        span_id: "repeat-ai-2",
        "gen_ai.input.messages": JSON.stringify([
          { role: "user", content: "try again" },
        ]),
        "gen_ai.output.messages": JSON.stringify([
          { role: "assistant", content: "I will retry that." },
        ]),
      },
    ]);

    const result = await getAIConversationDetails.handler(
      {
        organizationSlug: "test-org",
        conversationId: "conv-repeat",
      },
      baseContext,
    );

    const structuredContent = getStructuredContent(result);
    expect(structuredContent["messageCount"]).toBe(4);
    expect(structuredContent["timeline"]).toMatchObject([
      { type: "message", role: "user", spanId: "repeat-ai-1" },
      { type: "message", role: "assistant", spanId: "repeat-ai-1" },
      { type: "tool_call", name: "search_events", spanId: "repeat-tool-1" },
      { type: "message", role: "user", spanId: "repeat-ai-2" },
      { type: "message", role: "assistant", spanId: "repeat-ai-2" },
    ]);
  });

  it("orders messages and tool calls by span timestamp", async () => {
    mockConversationEndpoint("test-org", "conv-out-of-order", [
      {
        ...conversationSpans[1],
        "gen_ai.conversation.id": "conv-out-of-order",
        "precise.start_ts": 1713805402,
        "precise.finish_ts": 1713805402.1,
        span_id: "tool-second",
        "gen_ai.tool.name": "get_issue_details",
      },
      {
        ...conversationSpans[0],
        "gen_ai.conversation.id": "conv-out-of-order",
        "precise.start_ts": 1713805404,
        "precise.finish_ts": 1713805405,
        span_id: "ai-second",
        "gen_ai.input.messages": JSON.stringify([
          { role: "user", content: "summarize the event" },
        ]),
      },
      {
        ...conversationSpans[1],
        "gen_ai.conversation.id": "conv-out-of-order",
        "precise.start_ts": 1713805401,
        "precise.finish_ts": 1713805401.1,
        span_id: "tool-first",
        "gen_ai.tool.name": "search_events",
      },
      {
        ...conversationSpans[0],
        "gen_ai.conversation.id": "conv-out-of-order",
        "precise.start_ts": 1713805400,
        "precise.finish_ts": 1713805400.5,
        span_id: "ai-first",
        "gen_ai.input.messages": JSON.stringify([
          { role: "user", content: "find the failing event" },
        ]),
      },
    ]);

    const result = await getAIConversationDetails.handler(
      {
        organizationSlug: "test-org",
        conversationId: "conv-out-of-order",
      },
      baseContext,
    );

    const structuredContent = getStructuredContent(result);
    expect(structuredContent["timeline"]).toMatchObject([
      {
        type: "message",
        role: "user",
        spanId: "ai-first",
        timestamp: 1713805400000,
      },
      {
        type: "message",
        role: "assistant",
        spanId: "ai-first",
        timestamp: 1713805400500,
      },
      {
        type: "tool_call",
        name: "search_events",
        spanId: "tool-first",
        timestamp: 1713805401000,
      },
      {
        type: "tool_call",
        name: "get_issue_details",
        spanId: "tool-second",
        timestamp: 1713805402000,
      },
      {
        type: "message",
        role: "user",
        spanId: "ai-second",
        timestamp: 1713805404000,
      },
      {
        type: "message",
        role: "assistant",
        spanId: "ai-second",
        timestamp: 1713805405000,
      },
    ]);
  });

  it("keeps tool calls chronological after the final AI client span", async () => {
    mockConversationEndpoint("test-org", "conv-final-tool", [
      {
        ...conversationSpans[0],
        "gen_ai.conversation.id": "conv-final-tool",
        "precise.start_ts": 1713805400,
        "precise.finish_ts": 1713805401,
        span_id: "final-ai-1",
        "gen_ai.input.messages": JSON.stringify([
          { role: "user", content: "check the latest event" },
        ]),
        "gen_ai.output.messages": JSON.stringify([
          { role: "assistant", content: "I will inspect that event." },
        ]),
      },
      {
        ...conversationSpans[1],
        "gen_ai.conversation.id": "conv-final-tool",
        "precise.start_ts": 1713805402,
        "precise.finish_ts": 1713805403,
        span_id: "final-tool-1",
        "gen_ai.tool.name": "get_issue_details",
      },
    ]);

    const result = await getAIConversationDetails.handler(
      {
        organizationSlug: "test-org",
        conversationId: "conv-final-tool",
      },
      baseContext,
    );

    const structuredContent = getStructuredContent(result);
    expect(structuredContent["toolCallCount"]).toBe(1);
    expect(structuredContent["timeline"]).toMatchObject([
      { type: "message", role: "user", spanId: "final-ai-1" },
      { type: "message", role: "assistant", spanId: "final-ai-1" },
      {
        type: "tool_call",
        name: "get_issue_details",
        spanId: "final-tool-1",
        status: "ok",
      },
    ]);
  });

  it("counts only tool calls included in the transcript", async () => {
    const unnamedToolSpan: Record<string, unknown> = {
      ...conversationSpans[1],
      "gen_ai.conversation.id": "conv-unnamed-tool",
      "precise.start_ts": 1713805402,
      "precise.finish_ts": 1713805403,
      span_id: "unnamed-tool-1",
      "gen_ai.tool.name": undefined,
    };

    mockConversationEndpoint("test-org", "conv-unnamed-tool", [
      {
        ...conversationSpans[0],
        "gen_ai.conversation.id": "conv-unnamed-tool",
        "precise.start_ts": 1713805400,
        "precise.finish_ts": 1713805401,
        span_id: "unnamed-ai-1",
      },
      unnamedToolSpan,
    ]);

    const result = await getAIConversationDetails.handler(
      {
        organizationSlug: "test-org",
        conversationId: "conv-unnamed-tool",
      },
      baseContext,
    );

    const structuredContent = getStructuredContent(result);
    expect(structuredContent["toolCallCount"]).toBe(0);
    expect(structuredContent["timeline"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "message", spanId: "unnamed-ai-1" }),
      ]),
    );
    expect(structuredContent["timeline"]).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          spanId: "unnamed-tool-1",
        }),
      ]),
    );
  });

  it("marks steps whose content was not recorded", async () => {
    const metadataOnlySpans = [
      {
        ...conversationSpans[0],
        "gen_ai.conversation.id": "conv-metadata",
        "gen_ai.input.messages": undefined,
        "gen_ai.output.messages": undefined,
        "gen_ai.system_instructions": undefined,
      },
      {
        ...conversationSpans[1],
        "gen_ai.conversation.id": "conv-metadata",
        "gen_ai.tool.call.arguments": undefined,
        "gen_ai.tool.input": undefined,
      },
      {
        ...conversationSpans[1],
        "gen_ai.conversation.id": "conv-metadata",
        span_id: "4444444444444444",
        "precise.start_ts": 1713805402,
        "precise.finish_ts": 1713805403,
        "gen_ai.tool.call.arguments": undefined,
        "gen_ai.tool.input": undefined,
        "gen_ai.tool.call.result": JSON.stringify({ rows: 0 }),
      },
    ];
    mockConversationEndpoint("test-org", "conv-metadata", metadataOnlySpans);

    const result = await getAIConversationDetails.handler(
      { organizationSlug: "test-org", conversationId: "conv-metadata" },
      baseContext,
    );

    const structuredContent = getStructuredContent(result);
    expect(structuredContent["messageCount"]).toBe(0);
    expect(structuredContent["aiCallCount"]).toBe(1);
    expect(structuredContent["timeline"]).toMatchInlineSnapshot(`
      [
        {
          "content": "",
          "contentRecorded": false,
          "genAi": {
            "agentName": "triage-agent",
            "costTotalTokens": 42,
            "operationType": "ai_client",
            "requestModel": "gpt-5-mini",
            "responseModel": "gpt-5-mini-2026-05-01",
            "usageTotalTokens": 42,
          },
          "metadata": {
            "agentName": "triage-agent",
            "durationMs": 1500,
            "model": "gpt-5-mini-2026-05-01",
            "status": "ok",
            "totalTokens": 42,
          },
          "role": "assistant",
          "spanId": "1111111111111111",
          "timestamp": 1713805401500,
          "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "type": "message",
        },
        {
          "contentRecorded": false,
          "durationMs": 300,
          "genAi": {
            "operationType": "tool",
          },
          "name": "search_events",
          "spanId": "2222222222222222",
          "status": "ok",
          "timestamp": 1713805401700,
          "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "type": "tool_call",
        },
        {
          "durationMs": 1000,
          "genAi": {
            "operationType": "tool",
          },
          "name": "search_events",
          "spanId": "4444444444444444",
          "status": "ok",
          "timestamp": 1713805402000,
          "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "type": "tool_call",
        },
      ]
    `);
  });

  it("adds the top issues in the traces of a conversation with failed spans", async () => {
    const eventRequests: URL[] = [];
    mockConversationEndpoint("test-org", "conv-failed", [
      { ...conversationSpans[0], "gen_ai.conversation.id": "conv-failed" },
      {
        ...conversationSpans[1],
        "gen_ai.conversation.id": "conv-failed",
        "span.status": "internal_error",
      },
    ]);
    mswServer.use(
      http.get(
        "https://sentry.io/api/0/organizations/test-org/events/",
        ({ request }) => {
          eventRequests.push(new URL(request.url));
          return HttpResponse.json({
            data: [
              {
                trace: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                issue: "MCP-SERVER-7",
                "issue.id": 7001,
                "count()": 4,
              },
              {
                trace: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                issue: null,
                "issue.id": 0,
                "count()": 1,
              },
            ],
            meta: {},
          });
        },
      ),
    );

    const result = await getAIConversationDetails.handler(
      { organizationSlug: "test-org", conversationId: "conv-failed" },
      baseContext,
    );

    expect(eventRequests).toHaveLength(1);
    expect(eventRequests[0]?.searchParams.get("dataset")).toBe("errors");
    expect(eventRequests[0]?.searchParams.get("query")).toBe(
      "trace:[aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa]",
    );
    expect(eventRequests[0]?.searchParams.get("statsPeriod")).toBe("30d");
    const structuredContent = getStructuredContent(result);
    expect({
      errors: structuredContent["errors"],
      issueCount: structuredContent["issueCount"],
      issues: structuredContent["issues"],
    }).toMatchInlineSnapshot(`
      {
        "errors": 1,
        "issueCount": 1,
        "issues": [
          {
            "issueId": "7001",
            "shortId": "MCP-SERVER-7",
            "url": "https://test-org.sentry.io/issues/MCP-SERVER-7",
          },
        ],
      }
    `);
  });

  describe("transcript pages", () => {
    const LONG_TRACE = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const agentSpan: Record<string, unknown> = {
      "gen_ai.conversation.id": "conv-long",
      parent_span: null,
      "precise.start_ts": 1713805000,
      "precise.finish_ts": 1713805999,
      project: "mcp-server",
      "project.id": 4509109107622913,
      "span.name": "gen_ai.invoke_agent",
      "span.op": "gen_ai.invoke_agent",
      "span.status": "ok",
      span_id: "agent00000000000",
      trace: LONG_TRACE,
      "gen_ai.operation.type": "agent",
      "gen_ai.agent.name": "triage-agent",
    };
    // Each turn is a few thousand characters, so 12 of them span several pages.
    const longSpans = [
      agentSpan,
      ...Array.from({ length: 12 }, (_, turn) => ({
        "gen_ai.conversation.id": "conv-long",
        parent_span: "agent00000000000",
        "precise.start_ts": 1713805000 + turn * 10 + 1,
        "precise.finish_ts": 1713805000 + turn * 10 + 2,
        project: "mcp-server",
        "project.id": 4509109107622913,
        "span.name": "gen_ai.chat",
        "span.op": "gen_ai.chat",
        "span.status": "ok",
        span_id: `turn${String(turn).padStart(12, "0")}`,
        trace: LONG_TRACE,
        "gen_ai.operation.type": "ai_client",
        "gen_ai.input.messages": JSON.stringify([
          { role: "user", content: `Question ${turn}: ${"q".repeat(1500)}` },
        ]),
        "gen_ai.output.messages": JSON.stringify([
          { role: "assistant", content: `Answer ${turn}: ${"a".repeat(1500)}` },
        ]),
        "gen_ai.usage.total_tokens": 10,
      })),
    ];

    it("pages a long transcript and keeps totals conversation-wide", async () => {
      mockConversationEndpoint("test-org", "conv-long", longSpans);

      const first = await readPage({
        organizationSlug: "test-org",
        conversationId: "conv-long",
      });

      expect(first["spanCount"]).toBe(13);
      expect(first["messageCount"]).toBe(24);
      expect(first["totalTokens"]).toBe(120);
      expect(first.page).toMatchInlineSnapshot(`
        {
          "eventCount": 12,
          "nextCursor": "events:12",
          "number": 1,
          "previousCursor": null,
          "remainingEvents": 12,
          "remainingSpanSummaries": 6,
          "spanSummaryCount": 7,
          "totalEvents": 24,
          "totalPages": 2,
        }
      `);
      expect(JSON.stringify(first).length).toBeLessThan(30_000);

      const second = await readPage({
        organizationSlug: "test-org",
        conversationId: "conv-long",
        cursor: first.page.nextCursor ?? undefined,
      });
      expect(second.page.number).toBe(2);
      expect(second.page.previousCursor).toBe("events:0");
      expect(second["messageCount"]).toBe(24);
      expect(second.page.remainingEvents).toBe(
        first.page.remainingEvents - second.page.eventCount,
      );

      const all = await readAllPages({
        organizationSlug: "test-org",
        conversationId: "conv-long",
      });
      expect(all.timeline).toHaveLength(24);
      expect(all.timeline.map((event) => event.spanId)).toEqual(
        longSpans.slice(1).flatMap((span) => [span.span_id, span.span_id]),
      );
      expect(all.spanSummaries.map((summary) => summary.spanId)).toEqual(
        longSpans.map((span) => span.span_id),
      );
    });

    it("returns the page that holds a span", async () => {
      mockConversationEndpoint("test-org", "conv-long", longSpans);

      const focused = await readPage({
        organizationSlug: "test-org",
        conversationId: "conv-long",
        spanId: "turn000000000009",
      });
      expect(focused.page.number).toBeGreaterThan(1);
      expect(focused.timeline.map((event) => event.spanId)).toContain(
        "turn000000000009",
      );

      // The agent span has no timeline event; it rides with the first turn it starts before.
      const agent = await readPage({
        organizationSlug: "test-org",
        conversationId: "conv-long",
        spanId: "AGENT00000000000",
      });
      expect(agent.page.number).toBe(1);
      expect(agent.spanSummaries[0]?.spanId).toBe("agent00000000000");
    });

    it("pages span summaries when no span has a timeline event", async () => {
      const agentSpans = Array.from({ length: 40 }, (_, index) => ({
        ...agentSpan,
        span_id: `agent${String(index).padStart(11, "0")}`,
        "precise.start_ts": 1713805000 + index,
        "precise.finish_ts": 1713805000 + index + 1,
        "gen_ai.system_instructions": "s".repeat(2000),
      }));
      mockConversationEndpoint("test-org", "conv-long", agentSpans);

      const first = await readPage({
        organizationSlug: "test-org",
        conversationId: "conv-long",
      });
      expect(first.timeline).toEqual([]);
      expect(first.page.totalEvents).toBe(0);
      expect(first.page.nextCursor).not.toBeNull();
      expect(
        first.page.spanSummaryCount + first.page.remainingSpanSummaries,
      ).toBe(40);

      const all = await readAllPages({
        organizationSlug: "test-org",
        conversationId: "conv-long",
      });
      expect(all.spanSummaries).toHaveLength(40);
    });

    it.each([
      [
        "a cursor with a span ID",
        { cursor: "events:0", spanId: "turn000000000001" },
        "Pass either `cursor` or `spanId`, not both.",
      ],
      [
        "a malformed cursor",
        { cursor: "page-2" },
        "Invalid cursor. Pass `page.nextCursor` or `page.previousCursor` from the previous get_agent_conversation_details call, with the same other inputs.",
      ],
      [
        "a cursor past the end",
        { cursor: "events:999" },
        "Invalid cursor. Pass `page.nextCursor` or `page.previousCursor` from the previous get_agent_conversation_details call, with the same other inputs.",
      ],
      [
        "a span outside the conversation",
        { spanId: "ffffffffffffffff" },
        "Span ffffffffffffffff is not part of conversation conv-long. Use a span ID from its `timeline` or `spanSummaries`.",
      ],
    ])("rejects %s", async (_label, paging, message) => {
      mockConversationEndpoint("test-org", "conv-long", longSpans);

      await expect(
        getAIConversationDetails.handler(
          {
            organizationSlug: "test-org",
            conversationId: "conv-long",
            ...paging,
          },
          baseContext,
        ),
      ).rejects.toThrow(message);
    });
  });

  describe("by trace ID", () => {
    const TRACE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const EVENTS_URL = "https://sentry.io/api/0/organizations/test-org/events/";

    function mockTraceSpans(pages: Array<Array<Record<string, unknown>>>) {
      const requests: URL[] = [];
      mswServer.use(
        http.get(EVENTS_URL, ({ request }) => {
          const url = new URL(request.url);
          requests.push(url);
          const index = Number(url.searchParams.get("cursor") ?? 0);
          const next = index + 1 < pages.length;
          return HttpResponse.json(
            { data: pages[index] ?? [], meta: {} },
            next
              ? {
                  headers: {
                    Link: `<${EVENTS_URL}?cursor=${index + 1}>; rel="next"; results="true"; cursor="${index + 1}"`,
                  },
                }
              : undefined,
          );
        }),
      );
      return requests;
    }

    it("reads the transcript of a trace with no conversation ID", async () => {
      // The spans events endpoint returns a missing conversation ID as "".
      const requests = mockTraceSpans([
        conversationSpans.map((span) => ({
          ...span,
          "gen_ai.conversation.id": "",
        })),
      ]);

      const result = await getAIConversationDetails.handler(
        { organizationSlug: "test-org", traceId: TRACE.toUpperCase() },
        baseContext,
      );

      assertStructuredOnlyResult(result);
      const request = requests[0];
      expect(request?.searchParams.get("dataset")).toBe("spans");
      expect(request?.searchParams.get("query")).toBe(
        `trace:${TRACE} has:gen_ai.operation.type`,
      );
      expect(request?.searchParams.get("sampling")).toBe("HIGHEST_ACCURACY");
      expect(request?.searchParams.get("sort")).toBe("precise.start_ts");
      expect(request?.searchParams.get("statsPeriod")).toBe("30d");
      expect(request?.searchParams.getAll("field")).toEqual(
        expect.arrayContaining([
          "span_id",
          "parent_span",
          "precise.start_ts",
          "gen_ai.conversation.id",
          "gen_ai.input.messages",
          "gen_ai.tool.call.arguments",
        ]),
      );
      const content = getStructuredContent<ConversationDetailsForTest>(result);
      expect({
        kind: content["kind"],
        conversationId: content["conversationId"],
        traceId: content["traceId"],
        conversationIds: content["conversationIds"],
        title: content["title"],
        url: content["url"],
        spanCount: content["spanCount"],
        timeline: content.timeline.map((event) => event.type),
        notes: content["notes"],
      }).toMatchInlineSnapshot(`
        {
          "conversationId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "conversationIds": [],
          "kind": "trace",
          "notes": [
            "This trace has no agent span (\`gen_ai.operation.type:agent\`), only LLM and tool calls.",
            "No span in this trace has \`gen_ai.conversation.id\`, so agent conversation search does not list it.",
          ],
          "spanCount": 3,
          "timeline": [
            "message",
            "message",
            "tool_call",
            "message",
            "message",
          ],
          "title": null,
          "traceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "url": "https://test-org.sentry.io/explore/traces/trace/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        }
      `);
    });

    it("names the conversations a trace belongs to across span pages", async () => {
      const [chat, tool, final] = conversationSpans;
      const requests = mockTraceSpans([
        [
          {
            ...chat,
            span_id: "agent00000000000",
            "span.name": "gen_ai.invoke_agent",
            "gen_ai.operation.type": "agent",
            "gen_ai.conversation.id": "conv-123",
          },
          { ...chat, "gen_ai.conversation.id": "conv-123" },
        ],
        [
          { ...tool, "gen_ai.conversation.id": "" },
          { ...final, "gen_ai.conversation.id": "conv-456" },
        ],
      ]);

      const result = await getAIConversationDetails.handler(
        { organizationSlug: "test-org", traceId: TRACE, project: "42" },
        baseContext,
      );

      expect(requests).toHaveLength(2);
      expect(requests[0]?.searchParams.get("project")).toBe("42");
      expect(requests[1]?.searchParams.get("cursor")).toBe("1");
      const content = getStructuredContent<ConversationDetailsForTest>(result);
      expect(content["spanCount"]).toBe(4);
      expect(content["conversationIds"]).toEqual(["conv-123", "conv-456"]);
      expect(content["notes"]).toEqual([
        "3 of 4 spans in this trace belong to conversations `conv-123`, `conv-456`. Pass one as `conversationId` for that whole conversation, which can cover other traces.",
      ]);
    });

    it("explains a trace with no AI spans", async () => {
      mockTraceSpans([[]]);

      await expect(
        getAIConversationDetails.handler(
          { organizationSlug: "test-org", traceId: TRACE },
          baseContext,
        ),
      ).rejects.toThrow(
        `Trace ${TRACE} has no AI spans (\`has:gen_ai.operation.type\`) in the last 30d. Check the trace ID and \`project\`, or pass \`start\` and \`end\` around when it ran.`,
      );
    });

    it.each([
      { conversationId: "conv-123", traceId: TRACE },
      { organizationSlug: "test-org" },
    ])("needs exactly one of the two IDs: %o", (input) => {
      expect(getAIConversationDetails.validateRawInput?.(input)).toBe(
        "Pass either `conversationId` or `traceId` to read one trace, not both.",
      );
    });

    it.each([{ conversationId: "conv-123" }, { traceId: TRACE }])(
      "accepts %o",
      (input) => {
        expect(getAIConversationDetails.validateRawInput?.(input)).toBe(
          undefined,
        );
      },
    );
  });
});
