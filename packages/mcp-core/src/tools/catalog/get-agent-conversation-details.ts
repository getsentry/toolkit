// Catalog-only agent conversation detail lookup. This owns the MCP-facing
// transcript projection and keeps detail output chronological and debugger
// oriented instead of mirroring every raw span attribute.
import { z } from "zod";
import type { AITraceSpan, SentryApiService } from "../../api-client";
import { UserInputError } from "../../errors";
import { omitUndefined } from "../../internal/type-guards";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamCursor,
  ParamOrganizationSlug,
  ParamRegionUrl,
  ParamTraceId,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import {
  type ConversationIssues,
  findConversationIssues,
  issueHintSchema,
} from "../support/agent-conversation-issues";
import { paginateTranscript } from "../support/agent-transcript-pages";

type ToolCall = {
  type: "tool_call";
  name: string;
  spanId: string;
  traceId: string;
  timestamp: number;
  durationMs: number;
  status?: string;
  arguments?: string;
  input?: string;
  contentRecorded?: false;
  genAi?: GenAIAttributes;
};

type ConversationMessage = {
  type: "message";
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  spanId: string;
  traceId: string;
  userEmail?: string;
  contentRecorded?: false;
  metadata?: {
    agentName?: string;
    model?: string;
    totalTokens: number;
    status?: string;
    durationMs: number;
  };
  genAi?: GenAIAttributes;
};

type TimelineEvent = ConversationMessage | ToolCall;
type LookupWindow = {
  statsPeriod?: string;
  start?: string;
  end?: string;
};
type GenAIAttributes = {
  operationType?: string;
  agentName?: string;
  requestModel?: string;
  responseModel?: string;
  usageTotalTokens?: number;
  costTotalTokens?: number;
  systemInstructions?: string;
  inputMessages?: string;
  outputMessages?: string;
  requestMessages?: string;
  responseText?: string;
  responseObject?: string;
  toolDefinitions?: string;
  toolName?: string;
  toolCallArguments?: string;
  toolInput?: string;
  truncatedFields?: string[];
};
type GenAIMetadata = Pick<
  GenAIAttributes,
  | "operationType"
  | "agentName"
  | "requestModel"
  | "responseModel"
  | "usageTotalTokens"
  | "costTotalTokens"
>;
type SpanSummary = {
  spanId: string;
  traceId: string;
  parentSpanId?: string | null;
  project: string;
  projectId: string | number;
  timestamp: number;
  durationMs: number;
  spanName?: string;
  spanOp?: string;
  spanDescription?: string;
  spanStatus?: string;
  transaction?: string;
  isTransaction?: boolean;
  genAi?: GenAIAttributes;
};

const genAiAttributesSchema = z.object({
  operationType: z.string().optional(),
  agentName: z.string().optional(),
  requestModel: z.string().optional(),
  responseModel: z.string().optional(),
  usageTotalTokens: z.number().optional(),
  costTotalTokens: z.number().optional(),
  systemInstructions: z.string().optional(),
  inputMessages: z.string().optional(),
  outputMessages: z.string().optional(),
  requestMessages: z.string().optional(),
  responseText: z.string().optional(),
  responseObject: z.string().optional(),
  toolDefinitions: z.string().optional(),
  toolName: z.string().optional(),
  toolCallArguments: z.string().optional(),
  toolInput: z.string().optional(),
  truncatedFields: z.array(z.string()).optional(),
});

const toolCallGenAiAttributesSchema = genAiAttributesSchema.omit({
  toolName: true,
  toolCallArguments: true,
  toolInput: true,
  truncatedFields: true,
});

const toolCallSchema = z.object({
  type: z.literal("tool_call"),
  name: z.string(),
  spanId: z.string(),
  traceId: z.string(),
  timestamp: z.number(),
  durationMs: z.number(),
  status: z.string().optional(),
  arguments: z.string().optional(),
  input: z.string().optional(),
  contentRecorded: z.literal(false).optional(),
  genAi: toolCallGenAiAttributesSchema.optional(),
});

const conversationMessageSchema = z.object({
  type: z.literal("message"),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  timestamp: z.number(),
  spanId: z.string(),
  traceId: z.string(),
  userEmail: z.string().optional(),
  contentRecorded: z.literal(false).optional(),
  metadata: z
    .object({
      agentName: z.string().optional(),
      model: z.string().optional(),
      totalTokens: z.number(),
      status: z.string().optional(),
      durationMs: z.number(),
    })
    .optional(),
  genAi: genAiAttributesSchema.optional(),
});

const timelineEventSchema = z.discriminatedUnion("type", [
  conversationMessageSchema,
  toolCallSchema,
]);

const lookupWindowSchema = z.object({
  statsPeriod: z.string().optional(),
  start: z.string().optional(),
  end: z.string().optional(),
});

const spanSummarySchema = z.object({
  spanId: z.string(),
  traceId: z.string(),
  parentSpanId: z.string().nullable().optional(),
  project: z.string(),
  projectId: z.union([z.string(), z.number()]),
  timestamp: z.number(),
  durationMs: z.number(),
  spanName: z.string().optional(),
  spanOp: z.string().optional(),
  spanDescription: z.string().optional(),
  spanStatus: z.string().optional(),
  transaction: z.string().optional(),
  isTransaction: z.boolean().optional(),
  genAi: genAiAttributesSchema.optional(),
});

const transcriptPageSchema = z.object({
  number: z.number(),
  totalPages: z.number(),
  totalEvents: z.number(),
  eventCount: z.number(),
  remainingEvents: z.number(),
  spanSummaryCount: z.number(),
  remainingSpanSummaries: z.number(),
  nextCursor: z.string().nullable(),
  previousCursor: z.string().nullable(),
});

export const aiConversationDetailsOutputSchema = z.object({
  kind: z.enum(["conversation", "trace"]),
  conversationId: z.string(),
  traceId: z.string().optional(),
  conversationIds: z.array(z.string()).optional(),
  title: z.string().nullable(),
  organizationSlug: z.string(),
  url: z.string().url(),
  lookupWindow: lookupWindowSchema,
  startTimestamp: z.number().nullable(),
  endTimestamp: z.number().nullable(),
  traceIds: z.array(z.string()),
  projects: z.array(z.string()),
  spanCount: z.number(),
  errors: z.number(),
  issueCount: z.number().optional(),
  issues: z.array(issueHintSchema).optional(),
  aiCallCount: z.number(),
  messageCount: z.number(),
  toolCallCount: z.number(),
  totalTokens: z.number(),
  spanSummaries: z.array(spanSummarySchema),
  timeline: z.array(timelineEventSchema),
  page: transcriptPageSchema,
  notes: z.array(z.string()).optional(),
});

type AIConversationDetailsOutput = z.infer<
  typeof aiConversationDetailsOutputSchema
>;

function numeric(value: string | number | null | undefined): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function optionalNumeric(
  value: string | number | null | undefined,
): number | undefined {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function timestampMs(value: number): number {
  return Math.round(value * 1000);
}

function durationMs(span: AITraceSpan): number {
  return Math.round(
    (span["precise.finish_ts"] - span["precise.start_ts"]) * 1000,
  );
}

// Preview lengths for content that a page shows by default. Passing a span's
// `spanId` returns that span in full.
const CONTENT_PREVIEW_LENGTH = 1000;
const PAYLOAD_PREVIEW_LENGTH = 500;

/**
 * How a span's content is projected: as previews of at most `limit`
 * characters, or in full when `limit` is undefined. `truncatedSpanIds`
 * collects the spans that had something cut.
 */
type Projection = {
  limit: { content: number; payload: number } | undefined;
  truncatedSpanIds: Set<string>;
};

/** Cuts a value to `limit` characters and says how many were left out. */
function preview(
  value: string | undefined,
  limit: number | undefined,
  onTruncate: () => void,
): string | undefined {
  if (value === undefined || limit === undefined || value.length <= limit) {
    return value;
  }
  onTruncate();
  return `${value.slice(0, limit)}… (+${value.length - limit} chars)`;
}

function getOperationType(span: AITraceSpan): string | undefined {
  const explicit = span["gen_ai.operation.type"];
  if (explicit) {
    return explicit;
  }

  const spanName = span["span.name"];
  if (!spanName?.startsWith("gen_ai.")) {
    return undefined;
  }
  if (spanName === "gen_ai.execute_tool") {
    return "tool";
  }
  if (
    spanName === "gen_ai.invoke_agent" ||
    spanName === "gen_ai.create_agent"
  ) {
    return "agent";
  }
  if (spanName === "gen_ai.handoff") {
    return "handoff";
  }
  return "ai_client";
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function stringifyContent(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part === "object") {
          const record = part as Record<string, unknown>;
          if (typeof record["text"] === "string") {
            return record["text"];
          }
          if (typeof record["content"] === "string") {
            return record["content"];
          }
        }
        return null;
      })
      .filter((part): part is string => Boolean(part));
    return parts.length > 0 ? parts.join("\n") : null;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record["text"] === "string") {
      return record["text"];
    }
    if (typeof record["content"] === "string") {
      return record["content"];
    }
    if (typeof record["message"] === "string") {
      return record["message"];
    }
  }
  return value == null ? null : JSON.stringify(value);
}

function collectMessages(value: unknown): { role?: string; content: string }[] {
  const source =
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Array.isArray((value as Record<string, unknown>)["messages"])
      ? (value as Record<string, unknown>)["messages"]
      : value;

  if (!Array.isArray(source)) {
    const content = stringifyContent(source);
    return content ? [{ content }] : [];
  }

  return source
    .map((message) => {
      if (typeof message === "string") {
        return { content: message };
      }
      if (!message || typeof message !== "object") {
        return null;
      }
      const record = message as Record<string, unknown>;
      const content = stringifyContent(
        record["content"] ?? record["text"] ?? record,
      );
      if (!content) {
        return null;
      }
      return {
        role: typeof record["role"] === "string" ? record["role"] : undefined,
        content,
      };
    })
    .filter((message): message is { role?: string; content: string } =>
      Boolean(message),
    );
}

function extractUserContent(span: AITraceSpan): string | null {
  const raw =
    span["gen_ai.input.messages"] ?? span["gen_ai.request.messages"] ?? null;
  if (!raw) {
    return null;
  }
  if (raw === "[Filtered]") {
    return raw;
  }
  const messages = collectMessages(parseJson(raw));
  const userMessage = messages.findLast((message) => message.role === "user");
  return userMessage?.content ?? messages.at(-1)?.content ?? null;
}

function extractAssistantContent(span: AITraceSpan): string | null {
  const outputMessages = span["gen_ai.output.messages"];
  if (outputMessages) {
    if (outputMessages === "[Filtered]") {
      return outputMessages;
    }
    const messages = collectMessages(parseJson(outputMessages));
    const assistantMessage = messages.findLast(
      (message) => message.role === "assistant",
    );
    const content = assistantMessage?.content ?? messages.at(-1)?.content;
    if (content) {
      return content;
    }
  }

  return span["gen_ai.response.text"] ?? span["gen_ai.response.object"] ?? null;
}

/** The GenAI metadata a timeline event carries; its payloads live in its span summary. */
function buildGenAIMetadata(span: AITraceSpan): GenAIMetadata | undefined {
  const attributes = omitUndefined({
    operationType: getOperationType(span),
    agentName: span["gen_ai.agent.name"],
    requestModel: span["gen_ai.request.model"],
    responseModel: span["gen_ai.response.model"],
    usageTotalTokens: optionalNumeric(span["gen_ai.usage.total_tokens"]),
    costTotalTokens: optionalNumeric(span["gen_ai.cost.total_tokens"]),
  });
  return Object.keys(attributes).length > 0 ? attributes : undefined;
}

/** A tool span with a name gets a tool call event, which shows its arguments and input. */
function hasToolCallEvent(span: AITraceSpan): boolean {
  return getOperationType(span) === "tool" && Boolean(span["gen_ai.tool.name"]);
}

/**
 * Projects documented GenAI fields into the MCP contract. Each payload is
 * shown once: a tool call's arguments and input on its timeline event, and
 * every other raw payload here, as a preview unless the projection is full.
 */
function buildGenAIAttributes(
  span: AITraceSpan,
  projection: Projection,
): GenAIAttributes | undefined {
  const truncatedFields: string[] = [];
  const payload = (
    field: keyof GenAIAttributes,
    value: string | undefined,
  ): string | undefined =>
    preview(value, projection.limit?.payload, () => {
      truncatedFields.push(field);
    });
  const toolPayloads = !hasToolCallEvent(span);

  const attributes = omitUndefined({
    ...buildGenAIMetadata(span),
    systemInstructions: payload(
      "systemInstructions",
      span["gen_ai.system_instructions"],
    ),
    inputMessages: payload("inputMessages", span["gen_ai.input.messages"]),
    outputMessages: payload("outputMessages", span["gen_ai.output.messages"]),
    requestMessages: payload(
      "requestMessages",
      span["gen_ai.request.messages"],
    ),
    responseText: payload("responseText", span["gen_ai.response.text"]),
    responseObject: payload("responseObject", span["gen_ai.response.object"]),
    toolDefinitions: payload(
      "toolDefinitions",
      span["gen_ai.tool.definitions"],
    ),
    toolName: span["gen_ai.tool.name"],
    toolCallArguments: toolPayloads
      ? payload("toolCallArguments", span["gen_ai.tool.call.arguments"])
      : undefined,
    toolInput: toolPayloads
      ? payload("toolInput", span["gen_ai.tool.input"])
      : undefined,
    truncatedFields:
      truncatedFields.length > 0 ? truncatedFields.sort() : undefined,
  });
  if (truncatedFields.length > 0) {
    projection.truncatedSpanIds.add(span.span_id);
  }
  return Object.keys(attributes).length > 0 ? attributes : undefined;
}

/** Builds the MCP-facing span summary with IDs for raw span follow-up. */
function buildSpanSummary(
  span: AITraceSpan,
  projection: Projection,
): SpanSummary {
  return omitUndefined({
    spanId: span.span_id,
    traceId: span.trace,
    parentSpanId: span.parent_span,
    project: span.project,
    projectId: span["project.id"],
    timestamp: timestampMs(span["precise.start_ts"]),
    durationMs: durationMs(span),
    spanName: span["span.name"],
    spanOp: span["span.op"],
    spanDescription: span["span.description"],
    spanStatus: span["span.status"],
    transaction: span.transaction,
    isTransaction: span.is_transaction,
    genAi: buildGenAIAttributes(span, projection),
  });
}

/** Previews a timeline event's content and records the span when it was cut. */
function previewContent(
  span: AITraceSpan,
  value: string | undefined,
  projection: Projection,
): string | undefined {
  return preview(value, projection.limit?.content, () => {
    projection.truncatedSpanIds.add(span.span_id);
  });
}

// Attributes that hold what a step said or did, as opposed to its metadata.
const LLM_CONTENT_ATTRIBUTES = [
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.request.messages",
  "gen_ai.response.text",
  "gen_ai.response.object",
] as const;
const TOOL_CONTENT_ATTRIBUTES = [
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.input",
  "gen_ai.tool.call.result",
] as const;

/** Marks a step whose span recorded none of its content, so it is not read as empty. */
function contentNotRecorded(
  span: AITraceSpan,
  attributes: readonly (keyof AITraceSpan)[],
): false | undefined {
  return attributes.some((attribute) => span[attribute]) ? undefined : false;
}

// Sentry's failure_count(): a status other than ok, cancelled, or unknown.
const NON_FAILURE_STATUSES = new Set(["ok", "cancelled", "unknown"]);

function countFailedSpans(spans: AITraceSpan[]): number {
  return spans.filter((span) => {
    const status = span["span.status"];
    return (
      getOperationType(span) !== undefined &&
      status !== undefined &&
      !NON_FAILURE_STATUSES.has(status)
    );
  }).length;
}

function buildToolCall(
  span: AITraceSpan,
  projection: Projection,
): ToolCall | null {
  const name = span["gen_ai.tool.name"];
  if (!name) {
    return null;
  }

  return omitUndefined({
    type: "tool_call" as const,
    name,
    spanId: span.span_id,
    traceId: span.trace,
    timestamp: timestampMs(span["precise.start_ts"]),
    durationMs: durationMs(span),
    status: span["span.status"],
    arguments: previewContent(
      span,
      span["gen_ai.tool.call.arguments"],
      projection,
    ),
    input: previewContent(span, span["gen_ai.tool.input"], projection),
    contentRecorded: contentNotRecorded(span, TOOL_CONTENT_ATTRIBUTES),
    genAi: buildGenAIMetadata(span),
  });
}

function buildMessageEvents(
  span: AITraceSpan,
  projection: Projection,
): ConversationMessage[] {
  const spanDurationMs = durationMs(span);
  const genAi = buildGenAIMetadata(span);
  const metadata = omitUndefined({
    agentName: span["gen_ai.agent.name"],
    model: span["gen_ai.response.model"] ?? span["gen_ai.request.model"],
    totalTokens: numeric(span["gen_ai.usage.total_tokens"]),
    status: span["span.status"],
    durationMs: spanDurationMs,
  });
  const events: ConversationMessage[] = [];
  const userContent = extractUserContent(span);
  if (userContent) {
    events.push(
      omitUndefined({
        type: "message" as const,
        role: "user" as const,
        content: previewContent(span, userContent, projection) ?? "",
        timestamp: timestampMs(span["precise.start_ts"]),
        spanId: span.span_id,
        traceId: span.trace,
        userEmail: span["user.email"],
        metadata: undefined,
        genAi,
      }),
    );
  }

  const assistantContent = extractAssistantContent(span);
  if (assistantContent) {
    events.push(
      omitUndefined({
        type: "message" as const,
        role: "assistant" as const,
        content: previewContent(span, assistantContent, projection) ?? "",
        timestamp: timestampMs(span["precise.finish_ts"]),
        spanId: span.span_id,
        traceId: span.trace,
        metadata,
        genAi,
      }),
    );
  } else if (events.length === 0) {
    const contentRecorded = contentNotRecorded(span, LLM_CONTENT_ATTRIBUTES);
    // Keep the LLM call in the timeline when its span recorded only metadata.
    if (contentRecorded === false) {
      events.push(
        omitUndefined({
          type: "message" as const,
          role: "assistant" as const,
          content: "",
          contentRecorded,
          timestamp: timestampMs(span["precise.finish_ts"]),
          spanId: span.span_id,
          traceId: span.trace,
          metadata,
          genAi,
        }),
      );
    }
  } else {
    const lastEvent = events.at(-1);
    if (lastEvent) {
      // Replace, not merge: this span's metadata and genAi supersede the
      // previous span's values even when they are absent.
      const updated = { ...lastEvent };
      delete updated.metadata;
      delete updated.genAi;
      events[events.length - 1] = {
        ...updated,
        ...omitUndefined({ metadata, genAi }),
      };
    }
  }

  return events;
}

function extractTimeline(
  spans: AITraceSpan[],
  projection: Projection,
): TimelineEvent[] {
  const events: TimelineEvent[] = [];

  for (const span of spans) {
    const operationType = getOperationType(span);
    if (operationType === "tool") {
      const toolCall = buildToolCall(span, projection);
      if (toolCall) {
        events.push(toolCall);
      }
      continue;
    }
    if (operationType === "ai_client") {
      events.push(...buildMessageEvents(span, projection));
    }
  }

  return events.sort((a, b) => {
    const timestampDiff = a.timestamp - b.timestamp;
    if (timestampDiff !== 0) {
      return timestampDiff;
    }
    if (a.type !== b.type) {
      return a.type === "message" ? -1 : 1;
    }
    return a.spanId.localeCompare(b.spanId);
  });
}

function countAICalls(spans: AITraceSpan[]): number {
  return spans.filter((span) => getOperationType(span) === "ai_client").length;
}

/** Replaces the previews of one span on a page with its full content. */
function showSpanInFull(
  paged: { events: TimelineEvent[]; summaries: SpanSummary[] },
  span: AITraceSpan,
): { events: TimelineEvent[]; summaries: SpanSummary[] } {
  const full: Projection = { limit: undefined, truncatedSpanIds: new Set() };
  const fullEvents = extractTimeline([span], full);
  let next = 0;
  return {
    events: paged.events.map((event) =>
      event.spanId === span.span_id ? (fullEvents[next++] ?? event) : event,
    ),
    summaries: paged.summaries.map((summary) =>
      summary.spanId === span.span_id ? buildSpanSummary(span, full) : summary,
    ),
  };
}

/** What the transcript is read from: a conversation, or one trace's spans. */
type TranscriptSource =
  | { kind: "conversation"; conversationId: string }
  | { kind: "trace"; traceId: string; conversationIds: string[] };

/**
 * Notes for a transcript read by trace: whether the trace has an agent run,
 * which conversations its spans belong to, and whether spans were left out.
 */
function traceNotes(
  spans: AITraceSpan[],
  conversationIds: string[],
  hasMore: boolean,
): string[] {
  const notes: string[] = [];
  if (hasMore) {
    notes.push(
      `Only the first ${spans.length} AI spans of this trace were read, so the transcript and its totals stop there.`,
    );
  }
  if (!spans.some((span) => getOperationType(span) === "agent")) {
    notes.push(
      "This trace has no agent span (`gen_ai.operation.type:agent`), only LLM and tool calls.",
    );
  }
  if (conversationIds.length === 0) {
    notes.push(
      "No span in this trace has `gen_ai.conversation.id`, so agent conversation search does not list it.",
    );
  } else {
    const inConversation = spans.filter(
      (span) => span["gen_ai.conversation.id"],
    ).length;
    const shown = conversationIds.slice(0, 3).map((id) => `\`${id}\``);
    const more =
      conversationIds.length > shown.length
        ? ` and ${conversationIds.length - shown.length} more`
        : "";
    notes.push(
      `${inConversation} of ${spans.length} spans in this trace belong to ${conversationIds.length === 1 ? "conversation" : "conversations"} ${shown.join(", ")}${more}. Pass one as \`conversationId\` for that whole conversation, which can cover other traces.`,
    );
  }
  return notes;
}

/** Builds the stable structured artifact returned as conversation details. */
function buildConversationArtifact({
  apiService,
  organizationSlug,
  source,
  title,
  spans,
  lookupWindow,
  errors,
  issues,
  cursor,
  spanId,
  notes,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  source: TranscriptSource;
  title: string | null;
  spans: AITraceSpan[];
  lookupWindow: LookupWindow;
  errors: number;
  issues: ConversationIssues | undefined;
  cursor: string | undefined;
  spanId: string | undefined;
  notes: string[];
}): AIConversationDetailsOutput {
  const previews: Projection = {
    limit: { content: CONTENT_PREVIEW_LENGTH, payload: PAYLOAD_PREVIEW_LENGTH },
    truncatedSpanIds: new Set(),
  };
  const timeline = extractTimeline(spans, previews);
  const spanSummaries = spans
    .map((span) => buildSpanSummary(span, previews))
    .sort((a, b) => {
      const timestampDiff = a.timestamp - b.timestamp;
      if (timestampDiff !== 0) {
        return timestampDiff;
      }
      return a.spanId.localeCompare(b.spanId);
    });
  // Pages are cut on the previews, so a span shown in full never moves a page boundary.
  const paged = paginateTranscript({
    events: timeline,
    summaries: spanSummaries,
    cursor,
    spanId,
    conversationLabel:
      source.kind === "trace"
        ? `trace ${source.traceId}`
        : `conversation ${source.conversationId}`,
  });
  const focusedSpan = spanId
    ? spans.find((span) => span.span_id === spanId.toLowerCase())
    : undefined;
  const page = focusedSpan
    ? showSpanInFull(paged, focusedSpan)
    : { events: paged.events, summaries: paged.summaries };
  const cutSpanIds = [
    ...new Set(
      [...page.events, ...page.summaries]
        .map((item) => item.spanId)
        .filter(
          (id) =>
            id !== focusedSpan?.span_id && previews.truncatedSpanIds.has(id),
        ),
    ),
  ];
  const traceIds = [...new Set(spans.map((span) => span.trace))].sort();
  const projects = [...new Set(spans.map((span) => span.project))].sort();
  const startTimestamp =
    spans.length > 0
      ? Math.min(...spans.map((span) => span["precise.start_ts"]))
      : null;
  const endTimestamp =
    spans.length > 0
      ? Math.max(...spans.map((span) => span["precise.finish_ts"]))
      : null;

  if (cutSpanIds.length > 0) {
    notes.push(
      `Content ending in \`… (+N chars)\` is a preview. Pass a step's \`spanId\` for its full content, such as \`${cutSpanIds[0]}\`.`,
    );
  }

  return omitUndefined({
    ...(source.kind === "trace"
      ? {
          kind: source.kind,
          conversationId: source.traceId,
          traceId: source.traceId,
          conversationIds: source.conversationIds,
        }
      : { kind: source.kind, conversationId: source.conversationId }),
    title,
    organizationSlug,
    url:
      source.kind === "trace"
        ? apiService.getTraceUrl(organizationSlug, source.traceId)
        : apiService.getAIConversationUrl(
            organizationSlug,
            source.conversationId,
          ),
    lookupWindow,
    startTimestamp:
      startTimestamp === null ? null : timestampMs(startTimestamp),
    endTimestamp: endTimestamp === null ? null : timestampMs(endTimestamp),
    traceIds,
    projects,
    spanCount: spans.length,
    errors,
    ...issues,
    aiCallCount: countAICalls(spans),
    messageCount: timeline.filter(
      (event) => event.type === "message" && event.contentRecorded !== false,
    ).length,
    toolCallCount: timeline.filter((event) => event.type === "tool_call")
      .length,
    totalTokens: spans.reduce(
      (sum, span) => sum + numeric(span["gen_ai.usage.total_tokens"]),
      0,
    ),
    spanSummaries: page.summaries,
    timeline: page.events,
    page: paged.page,
    notes: notes.length > 0 ? notes : undefined,
  });
}

const ONE_ID_REQUIRED =
  "Pass either `conversationId` or `traceId` to read one trace, not both.";

/** Exactly one of the two IDs says what to read. */
function validateTranscriptInput(
  params: Readonly<Record<string, unknown>>,
): string | undefined {
  return Boolean(params["conversationId"]) === Boolean(params["traceId"])
    ? ONE_ID_REQUIRED
    : undefined;
}

export default defineTool({
  name: "get_agent_conversation_details",
  title: "Get Agent Conversation Details",
  skills: ["inspect", "triage", "seer"],
  requiredScopes: ["event:read", "project:read"],

  description:
    "Get the transcript of one Sentry agent conversation (formerly AI conversation), or of one trace's AI spans for agent runs without a conversation ID: user and assistant messages and tool calls in order, with trace and span IDs for debugging. Long transcripts come in pages of about 25k characters with content previews; asking for one span returns its full content. To find conversations, use search_agent_conversations.",

  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    conversationId: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "The agent conversation ID from gen_ai.conversation.id. Pass this or `traceId`.",
      ),
    traceId: ParamTraceId.optional().describe(
      "Trace ID to read instead of a conversation: the transcript of that trace's gen_ai spans, for runs with no gen_ai.conversation.id.",
    ),
    project: z
      .string()
      .trim()
      .optional()
      .describe(
        "Numeric project ID to scope the lookup; omit to search all projects.",
      ),
    start: z
      .string()
      .trim()
      .optional()
      .describe("Start of the lookup window; requires end."),
    end: z
      .string()
      .trim()
      .optional()
      .describe("End of the lookup window; requires start."),
    cursor: ParamCursor.optional(),
    spanId: z
      .string()
      .trim()
      .optional()
      .describe(
        "Span ID to jump to: returns the transcript page that holds this span, with that span's content in full. Not with `cursor`.",
      ),
    regionUrl: ParamRegionUrl.optional(),
  },

  validateRawInput: validateTranscriptInput,

  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: aiConversationDetailsOutputSchema,

  async handler(params, context: ServerContext) {
    const { conversationId, traceId } = params;
    setTargetTagsAndAttributes({
      organizationSlug: params.organizationSlug,
      aiConversationId: conversationId ?? null,
      traceId: traceId ?? null,
    });

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });

    let constrainedProjectId: string | undefined;
    if (context.constraints.projectSlug) {
      const constrainedProject = await apiService.getProject({
        organizationSlug: params.organizationSlug,
        projectSlugOrId: context.constraints.projectSlug,
      });
      constrainedProjectId = String(constrainedProject.id);
    }
    const projectId = constrainedProjectId ?? params.project;
    const lookupWindow =
      params.start && params.end
        ? { start: params.start, end: params.end }
        : { statsPeriod: "30d" };

    let source: TranscriptSource;
    let title: string | null = null;
    let spans: AITraceSpan[];
    let notes: string[] = [];
    if (traceId) {
      const trace = await apiService.getAITraceSpans({
        organizationSlug: params.organizationSlug,
        traceId,
        project: projectId,
        start: params.start,
        end: params.end,
      });
      spans = trace.spans;
      if (spans.length === 0) {
        const window = lookupWindow.statsPeriod
          ? `in the last ${lookupWindow.statsPeriod}`
          : `from ${params.start} to ${params.end}`;
        throw new UserInputError(
          `Trace ${traceId} has no AI spans (\`has:gen_ai.operation.type\`) ${window}. Check the trace ID and \`project\`, or pass \`start\` and \`end\` around when it ran.`,
        );
      }
      const conversationIds = [
        ...new Set(
          spans.flatMap((span) => span["gen_ai.conversation.id"] ?? []),
        ),
      ].sort();
      source = {
        kind: "trace",
        traceId: traceId.toLowerCase(),
        conversationIds,
      };
      notes = traceNotes(spans, conversationIds, trace.hasMore);
    } else if (conversationId) {
      const conversation = await apiService.getAIConversation(
        {
          organizationSlug: params.organizationSlug,
          conversationId,
          project: projectId ?? "-1",
          start: params.start,
          end: params.end,
        },
        undefined,
      );
      spans = conversation.spans;
      title = conversation.title;
      source = { kind: "conversation", conversationId };
    } else {
      // validateRawInput requires one of the two IDs.
      throw new UserInputError(ONE_ID_REQUIRED);
    }

    const issueKey =
      source.kind === "trace" ? source.traceId : source.conversationId;
    const errors = countFailedSpans(spans);
    const issues =
      errors > 0
        ? (
            await findConversationIssues({
              apiService,
              organizationSlug: params.organizationSlug,
              conversations: [
                {
                  conversationId: issueKey,
                  traceIds: [...new Set(spans.map((span) => span.trace))],
                },
              ],
              projectId: constrainedProjectId,
              ...lookupWindow,
            })
          ).get(issueKey)
        : undefined;

    const artifact = buildConversationArtifact({
      apiService,
      organizationSlug: params.organizationSlug,
      source,
      title,
      spans,
      lookupWindow,
      errors,
      issues,
      cursor: params.cursor,
      spanId: params.spanId,
      notes,
    });
    return structuredResult(artifact);
  },
});
