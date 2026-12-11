// Issue hints for agent conversations with failed spans: the issues whose error
// events share a trace with the conversation, fetched in one errors query per
// tool call. search_agent_conversations and get_agent_conversation_details
// both return them.
import { z } from "zod";
import { ApiClientError, type SentryApiService } from "../../api-client";
import { ConfigurationError } from "../../errors";
import { logIssue } from "../../telem/logging";

const MAX_ISSUE_HINTS = 2;
// The events endpoint returns at most 100 rows, one per trace and issue.
const MAX_TRACE_IDS = 100;
const MAX_ROWS = 100;
const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/i;

export const issueHintSchema = z.object({
  issueId: z.string(),
  shortId: z.string(),
  url: z.string().url(),
});

export type IssueHint = z.infer<typeof issueHintSchema>;

export type ConversationIssues = {
  issueCount: number;
  issues: IssueHint[];
};

type TraceIssue = {
  traceId: string;
  issueId: string;
  shortId: string;
  events: number;
};

const traceIssueRowsSchema = z.object({
  data: z.array(
    z.object({
      trace: z.string(),
      issue: z.string().nullable(),
      "issue.id": z.union([z.string(), z.number()]).nullable(),
      "count()": z.number(),
    }),
  ),
});

/**
 * Looks up the issues of every given conversation in one errors query, keyed
 * by conversation ID. A conversation is left out when the lookup fails or when
 * its traces do not fit in the query.
 */
export async function findConversationIssues({
  apiService,
  organizationSlug,
  conversations,
  projectId,
  statsPeriod,
  start,
  end,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  conversations: Array<{ conversationId: string; traceIds: string[] }>;
  projectId?: string | undefined;
  statsPeriod?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
}): Promise<Map<string, ConversationIssues>> {
  const queried: Array<{ conversationId: string; traceIds: string[] }> = [];
  const traceIds = new Set<string>();
  for (const conversation of conversations) {
    const ids = conversation.traceIds.filter((id) => TRACE_ID_PATTERN.test(id));
    const newIds = ids.filter((id) => !traceIds.has(id));
    if (ids.length === 0 || traceIds.size + newIds.length > MAX_TRACE_IDS) {
      continue;
    }
    for (const id of newIds) {
      traceIds.add(id);
    }
    queried.push({
      conversationId: conversation.conversationId,
      traceIds: ids,
    });
  }

  const result = new Map<string, ConversationIssues>();
  if (traceIds.size === 0) {
    return result;
  }

  let rows: TraceIssue[];
  try {
    rows = await fetchTraceIssues({
      apiService,
      organizationSlug,
      traceIds: [...traceIds],
      projectId,
      statsPeriod,
      start,
      end,
    });
  } catch (error) {
    if (
      !apiService.signal?.aborted &&
      !(error instanceof ApiClientError) &&
      !(error instanceof ConfigurationError)
    ) {
      logIssue(error, {
        loggerScope: ["tools", "agent-conversations", "issues"],
        contexts: { request: { organizationSlug, traces: traceIds.size } },
      });
    }
    return result;
  }

  for (const { conversationId, traceIds: conversationTraceIds } of queried) {
    const traces = new Set(conversationTraceIds);
    const byIssue = new Map<string, TraceIssue>();
    for (const row of rows) {
      if (!traces.has(row.traceId)) {
        continue;
      }
      const existing = byIssue.get(row.issueId);
      byIssue.set(row.issueId, {
        ...row,
        events: (existing?.events ?? 0) + row.events,
      });
    }
    const issues = [...byIssue.values()].sort(
      (a, b) => b.events - a.events || a.shortId.localeCompare(b.shortId),
    );
    result.set(conversationId, {
      issueCount: issues.length,
      issues: issues.slice(0, MAX_ISSUE_HINTS).map((issue) => ({
        issueId: issue.issueId,
        shortId: issue.shortId,
        url: apiService.getIssueUrl(organizationSlug, issue.shortId),
      })),
    });
  }
  return result;
}

async function fetchTraceIssues({
  apiService,
  organizationSlug,
  traceIds,
  projectId,
  statsPeriod,
  start,
  end,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  traceIds: string[];
  projectId?: string | undefined;
  statsPeriod?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
}): Promise<TraceIssue[]> {
  const response = await apiService.searchEvents({
    organizationSlug,
    dataset: "errors",
    query: `trace:[${traceIds.join(",")}]`,
    fields: ["trace", "issue", "issue.id", "count()"],
    sort: "-count()",
    limit: MAX_ROWS,
    projectId,
    ...(start && end ? { start, end } : statsPeriod ? { statsPeriod } : {}),
  });

  return traceIssueRowsSchema.parse(response).data.flatMap((row) => {
    const issueId = row["issue.id"];
    // The events endpoint reports events without an issue as issue.id 0, and
    // an issue it cannot resolve as "unknown" (handle_issues in getsentry/sentry
    // src/sentry/api/bases/organization_events.py).
    if (
      !row.issue ||
      row.issue === "unknown" ||
      !issueId ||
      String(issueId) === "0"
    ) {
      return [];
    }
    return [
      {
        traceId: row.trace,
        issueId: String(issueId),
        shortId: row.issue,
        events: row["count()"],
      },
    ];
  });
}
