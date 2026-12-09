import { z } from "zod";
import { ApiClientError, type SentryApiService } from "../../api-client";
import type { Event } from "../../api-client/types";
import { ConfigurationError } from "../../errors";
import { logIssue } from "../../telem/logging";
import { getEventTimestamp } from "./issue-event-payload";

/**
 * The Tool Calls section Sentry shows on agent feedback: the MCP tool calls the
 * agent made in the minutes before it sent the report. Mirrors
 * `static/app/components/feedback/feedbackItem/toolCallQueries.ts` in
 * getsentry/sentry, so both list the same calls and mark the same one reported.
 */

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

const SCOPE_KEYS = [
  "mcp.session.id",
  "user.id",
  "user.email",
  "user.username",
  "trace",
] as const;

type ToolCallScope = { key: (typeof SCOPE_KEYS)[number]; value: string };

export const agentFeedbackToolCallsSchema = z
  .object({
    reportedTool: z
      .string()
      .describe("The tool the agent named in its report."),
    scope: z
      .object({ key: z.enum(SCOPE_KEYS), value: z.string() })
      .describe(
        "What the calls were matched on: the MCP session, else the user, else the trace.",
      ),
    calls: z.array(
      z.object({
        toolName: z.string().nullable(),
        status: z.string().nullable(),
        durationMs: z.number().nullable(),
        secondsBeforeReport: z.number().nullable(),
        traceId: z.string(),
        spanId: z.string(),
        failed: z.boolean(),
        reported: z
          .boolean()
          .describe(
            "The call the report is about: the first failed call of the reported tool, else its latest call.",
          ),
      }),
    ),
  })
  .describe(
    `MCP tool calls in the ${LOOKBACK_MS / 60_000} minutes before an agent's feedback report, newest first, up to ${MAX_TOOL_CALLS}. Pass a call's traceId and spanId to get_span_details for its arguments and result.`,
  );

export type AgentFeedbackToolCalls = z.output<
  typeof agentFeedbackToolCallsSchema
>;
type ToolCall = AgentFeedbackToolCalls["calls"][number];

/** The tool an agent's feedback names, or undefined for any other feedback. */
export function getReportedTool(event: Event): string | undefined {
  if (event.contexts?.["feedback"]?.["source"] !== "mcp_agent") {
    return undefined;
  }
  return getTag(event, "feedback.tool");
}

/**
 * The span search for the calls before the report, or null when there is nothing to scope it
 * to. Never scoped by IP address: it's personal data, and the scope goes into the query.
 */
export function getToolCallSearch(event: Event): {
  scope: ToolCallScope;
  query: string;
  start: string;
  end: string;
  submittedAt: number;
} | null {
  const submittedAt = getEventTimestamp(event)?.getTime();
  const scope = getToolCallScope(event);
  if (submittedAt === undefined || !scope) {
    return null;
  }

  const filters = [
    "span.op:mcp.server",
    "mcp.method.name:tools/call",
    formatFilter(scope.key, scope.value),
  ];
  // leaves out the submission itself, which can share the trace with the calls
  const submissionSpanId = getString(event.contexts?.["trace"]?.["span_id"]);
  if (getTraceId(event) && submissionSpanId) {
    filters.push(formatFilter("!span_id", submissionSpanId));
  }

  return {
    scope,
    query: filters.join(" "),
    start: new Date(submittedAt - LOOKBACK_MS).toISOString(),
    end: new Date(submittedAt + END_PADDING_MS).toISOString(),
    submittedAt,
  };
}

/**
 * The tool calls before an agent's feedback report, or undefined when the event is not agent
 * feedback, names no tool, has no scope, or the lookup fails. Never fails the caller.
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
  const reportedTool = getReportedTool(event);
  const search = reportedTool ? getToolCallSearch(event) : null;
  if (!reportedTool || !search) {
    return undefined;
  }

  try {
    const response = await apiService.searchEvents({
      organizationSlug,
      projectId,
      dataset: "spans",
      query: search.query,
      fields: TOOL_CALL_FIELDS,
      limit: MAX_TOOL_CALLS,
      sort: "-timestamp",
      start: search.start,
      end: search.end,
    });
    const calls = parseToolCalls(response, search.submittedAt);
    markReportedCall(calls, reportedTool);
    return { reportedTool, scope: search.scope, calls };
  } catch (error) {
    if (
      !(error instanceof ApiClientError) &&
      !(error instanceof ConfigurationError)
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

/**
 * `unknown` isn't a failure because the traces table hides it too. `unset` is what
 * OpenTelemetry reports when a span ends without a status.
 */
function isFailedStatus(status: string | null): boolean {
  return (
    !!status && status !== "ok" && status !== "unknown" && status !== "unset"
  );
}

function getToolCallScope(event: Event): ToolCallScope | null {
  const session =
    getTag(event, "mcp.session.id") ??
    getString(
      (
        event.contexts?.["trace"]?.["data"] as
          | Record<string, unknown>
          | undefined
      )?.["mcp.session.id"],
    );
  if (session) {
    return { key: "mcp.session.id", value: session };
  }

  const user = event.user;
  const userScopes = [
    ["user.id", user?.id],
    ["user.email", user?.email],
    ["user.username", user?.username],
  ] as const;
  for (const [key, value] of userScopes) {
    if (value) {
      return { key, value };
    }
  }

  const traceId = getTraceId(event);
  return traceId ? { key: "trace", value: traceId } : null;
}

/** The event's trace, unless Relay made one up because the SDK sent none. */
function getTraceId(event: Event): string | undefined {
  const traceId = getString(event.contexts?.["trace"]?.["trace_id"]);
  return traceId && !hasSyntheticTrace(event) ? traceId : undefined;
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

function parseToolCalls(response: unknown, submittedAt: number): ToolCall[] {
  const rows = (response as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) {
    return [];
  }

  const calls: ToolCall[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") {
      continue;
    }
    const record = row as Record<string, unknown>;
    const spanId = getString(record["id"]);
    const traceId = getString(record["trace"]);
    if (!spanId || !traceId) {
      continue;
    }
    const status = getString(record["span.status"]) ?? null;
    calls.push({
      toolName:
        getString(record["gen_ai.tool.name"]) ??
        getString(record["mcp.tool.name"]) ??
        null,
      status,
      durationMs: getNumber(record["span.duration"]),
      secondsBeforeReport: getSecondsBefore(record["timestamp"], submittedAt),
      traceId,
      spanId,
      failed: isFailedStatus(status),
      reported: false,
    });
  }
  return calls;
}

function markReportedCall(calls: ToolCall[], reportedTool: string): void {
  const reportedCalls = calls.filter((call) => call.toolName === reportedTool);
  const reported =
    reportedCalls.find((call) => call.failed) ?? reportedCalls.at(0);
  if (reported) {
    reported.reported = true;
  }
}

function getSecondsBefore(
  timestamp: unknown,
  submittedAt: number,
): number | null {
  const time = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
  if (Number.isNaN(time)) {
    return null;
  }
  // a call in the padded last second would read as after the report
  return Math.max(0, Math.round((submittedAt - time) / 1000));
}

function getTag(event: Event, key: string): string | undefined {
  return getString(event.tags?.find((tag) => tag.key === key)?.value);
}

function getString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function getNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A `key:value` filter, quoted when the value would otherwise split the query. */
function formatFilter(key: string, value: string): string {
  const escaped = value.replaceAll("*", "\\*");
  return /[\s"(),]/.test(escaped)
    ? `${key}:"${escaped.replaceAll('"', '\\"')}"`
    : `${key}:${escaped}`;
}
