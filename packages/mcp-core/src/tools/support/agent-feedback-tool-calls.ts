import { z } from "zod";
import { ApiClientError, type SentryApiService } from "../../api-client";
import type { Event } from "../../api-client/types";
import { ConfigurationError } from "../../errors";
import { isPlainObject } from "../../internal/type-guards";
import { logIssue } from "../../telem/logging";
import { getEventTimestamp } from "./issue-event-payload";

const LOOKBACK_MS = 10 * 60 * 1000;
// the event time is cut to the second, which would drop calls made in the second before the report
const END_PADDING_MS = 1000;
const MAX_TOOL_CALLS = 25;
const TOOL_CALL_FIELDS = [
  "id",
  "trace",
  "gen_ai.tool.name",
  "mcp.tool.name",
  "span.status",
  "span.duration",
  "timestamp",
];

export const agentFeedbackToolCallsSchema = z
  .object({
    reportedTool: z
      .string()
      .describe("The tool the agent named in its report."),
    scope: z
      .object({
        key: z.enum(["mcp.session.id", "user.id", "user.email", "trace"]),
        value: z.string(),
      })
      .describe("What the calls were matched on."),
    routingHint: z.string().optional(),
    calls: z.array(
      z.object({
        status: z.string().nullable(),
        durationMs: z.number().nullable(),
        timestamp: z.string(),
        secondsBeforeReport: z.number(),
        traceId: z.string(),
        spanId: z.string(),
        failed: z.boolean(),
        reported: z
          .boolean()
          .describe(
            "The call the report is about: the first failed call, else the latest one.",
          ),
      }),
    ),
  })
  .describe(
    `Calls to the reported tool in the ${LOOKBACK_MS / 60_000} minutes before an agent's feedback report, newest first, up to ${MAX_TOOL_CALLS}.`,
  );

export type AgentFeedbackToolCalls = z.output<
  typeof agentFeedbackToolCallsSchema
>;
type ToolCall = AgentFeedbackToolCalls["calls"][number];
type ToolCallScope = AgentFeedbackToolCalls["scope"];

const SPAN_ID = /^[a-f0-9]{16}$/i;
const TRACE_ID = /^[a-f0-9]{32}$/i;

const toolCallRow = z.object({
  id: z.string().regex(SPAN_ID),
  trace: z.string().regex(TRACE_ID),
  "gen_ai.tool.name": z.string().nullish(),
  "mcp.tool.name": z.string().nullish(),
  "span.status": z.string().nullish(),
  "span.duration": z.number().nullish(),
  timestamp: z.iso.datetime({ offset: true }),
});

const spanSearch = z.object({
  data: z.array(z.unknown()),
  meta: z.object({ routingHint: z.string().nullish() }).optional(),
});

/**
 * The same lookup as the Tool Calls section of agent feedback (`toolCallQueries.ts` in
 * getsentry/sentry), narrowed to the reported tool so a busy user's other calls can't push
 * its calls past the limit.
 */
export async function maybeFindAgentFeedbackToolCalls({
  apiService,
  organizationSlug,
  projectId,
  event,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  projectId: string;
  event: Event;
}): Promise<AgentFeedbackToolCalls | undefined> {
  if (event.contexts?.["feedback"]?.["source"] !== "mcp_agent") {
    return undefined;
  }
  const reportedTool = getTag(event, "feedback.tool");
  const submittedAt = getEventTimestamp(event)?.getTime();
  const scope = getScope(event);
  if (!reportedTool || submittedAt === undefined || !scope) {
    return undefined;
  }

  const name = quoteLiteral(reportedTool);
  const filters = [
    "span.op:mcp.server",
    "mcp.method.name:tools/call",
    `${scope.key}:${quoteLiteral(scope.value)}`,
    `(gen_ai.tool.name:${name} OR mcp.tool.name:${name})`,
  ];
  const submission = event.contexts["trace"]?.["span_id"];
  if (typeof submission === "string" && SPAN_ID.test(submission)) {
    filters.push(`!span_id:"${submission}"`);
  }

  try {
    const response = spanSearch.parse(
      await apiService.searchEvents({
        organizationSlug,
        projectId,
        dataset: "spans",
        query: filters.join(" "),
        fields: TOOL_CALL_FIELDS,
        limit: MAX_TOOL_CALLS,
        sort: "-timestamp",
        start: new Date(submittedAt - LOOKBACK_MS).toISOString(),
        end: new Date(submittedAt + END_PADDING_MS).toISOString(),
      }),
    );
    const calls: ToolCall[] = [];
    for (const row of response.data) {
      const { data } = toolCallRow.safeParse(row);
      // Match Sentry's preferred name when both SDK attributes are present.
      if (
        data &&
        (data["gen_ai.tool.name"] || data["mcp.tool.name"]) === reportedTool
      ) {
        calls.push(toToolCall(data, submittedAt));
      }
    }
    const reported = calls.find((call) => call.failed) ?? calls[0];
    if (reported) {
      reported.reported = true;
    }
    return {
      reportedTool,
      scope,
      calls,
      routingHint: response.meta?.routingHint ?? undefined,
    };
  } catch (error) {
    if (
      !(error instanceof ApiClientError) &&
      !(error instanceof ConfigurationError) &&
      !apiService.signal?.aborted
    ) {
      logIssue(error, {
        loggerScope: [
          "tools",
          "get-issue-details",
          "agent-feedback-tool-calls",
        ],
        contexts: { request: { organizationSlug, eventId: event.id } },
      });
    }
    return undefined;
  }
}

// Sentry still treats * as a wildcard inside a quoted filter.
function quoteLiteral(value: string): string {
  return `"${value.replaceAll('"', '\\"').replaceAll("*", "\\*")}"`;
}

function identifier(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    /^\[(filtered|redacted)\]$/i.test(value)
  ) {
    return undefined;
  }
  // A trailing backslash escapes the closing quote in Sentry's search grammar.
  return value.endsWith("\\") || value.includes("\\*") ? undefined : value;
}

/** Never match by username or IP, which can belong to several callers. */
function getScope(event: Event): ToolCallScope | null {
  const trace = event.contexts?.["trace"];
  const data = trace?.["data"];
  const session =
    getTag(event, "mcp.session.id") ??
    (isPlainObject(data) ? identifier(data["mcp.session.id"]) : undefined);
  if (session) {
    return { key: "mcp.session.id", value: session };
  }
  const id = identifier(event.user?.id);
  if (id) {
    return { key: "user.id", value: id };
  }
  const email = identifier(event.user?.email);
  if (email) {
    return { key: "user.email", value: email };
  }
  const traceId = trace?.["trace_id"];
  return typeof traceId === "string" &&
    TRACE_ID.test(traceId) &&
    !hasSyntheticTrace(event)
    ? { key: "trace", value: traceId }
    : null;
}

function hasSyntheticTrace(event: Event): boolean {
  const meta = event._meta as
    | {
        contexts?: {
          trace?: { trace_id?: { ""?: { err?: unknown } } };
        };
      }
    | null
    | undefined;
  const errors = meta?.contexts?.trace?.trace_id?.[""]?.err;
  return (
    Array.isArray(errors) &&
    errors.some(
      (error: unknown) =>
        (Array.isArray(error) ? error[0] : error) === "trace_id.missing",
    )
  );
}

function toToolCall(
  row: z.infer<typeof toolCallRow>,
  submittedAt: number,
): ToolCall {
  const status = row["span.status"] ?? null;
  return {
    status,
    durationMs: row["span.duration"] ?? null,
    timestamp: row.timestamp,
    // a call in the padded last second would read as after the report
    secondsBeforeReport: Math.max(
      0,
      Math.round((submittedAt - Date.parse(row.timestamp)) / 1000),
    ),
    traceId: row.trace,
    spanId: row.id,
    failed: isFailedStatus(status),
    reported: false,
  };
}

/**
 * `unknown` isn't a failure because the traces table hides it too. `unset` is what
 * OpenTelemetry reports when a span ends without a status.
 */
function isFailedStatus(status: string | null): boolean {
  return (
    !!status && status !== "ok" && status !== "unknown" && status !== "unset"
  );
}

function getTag(event: Event, key: string): string | undefined {
  return identifier(event.tags?.find((tag) => tag.key === key)?.value);
}
