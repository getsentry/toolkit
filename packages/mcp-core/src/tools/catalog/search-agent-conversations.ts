// Catalog-only Agent Conversations search. This owns the MCP-facing projection for
// Sentry's conversation list endpoint. Omitting `sort` keeps the backend default
// order (`-conversation.age`, most recent first).
import { z } from "zod";
import type { AIConversationSummary, SentryApiService } from "../../api-client";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamPeriod,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import {
  type ConversationIssues,
  findConversationIssues,
  issueHintSchema,
} from "../support/agent-conversation-issues";
import type { ServerContext } from "../../types";
import { isNumericId } from "../../utils/slug-validation";

const PREVIEW_LENGTH = 240;
// The sort enum of the conversation list endpoint: AI_CONVERSATIONS_SORT_FIELDS in
// getsentry/sentry src/sentry/ai_monitoring/constants.py, each also with `-`.
const SORT_OPTIONS = [
  "conversation.conversationId",
  "-conversation.conversationId",
  "conversation.age",
  "-conversation.age",
  "conversation.timeSpan",
  "-conversation.timeSpan",
  "conversation.errors",
  "-conversation.errors",
  "conversation.generationDuration",
  "-conversation.generationDuration",
  "conversation.inputTokens",
  "-conversation.inputTokens",
  "conversation.llmCalls",
  "-conversation.llmCalls",
  "conversation.outputTokens",
  "-conversation.outputTokens",
  "conversation.toolCalls",
  "-conversation.toolCalls",
  "conversation.toolErrors",
  "-conversation.toolErrors",
  "conversation.totalCost",
  "-conversation.totalCost",
  "conversation.totalTokens",
  "-conversation.totalTokens",
] as const;
const TRACE_ID_SAMPLE_SIZE = 3;
const usdFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumSignificantDigits: 3,
});

const aiConversationSearchResultSchema = z.object({
  conversationId: z.string(),
  title: z.string().nullable(),
  url: z.string().url(),
  startTimestamp: z.number(),
  endTimestamp: z.number(),
  durationMs: z.number(),
  errors: z.number(),
  issueCount: z.number().optional(),
  issues: z.array(issueHintSchema).optional(),
  aiCallCount: z.number(),
  toolCallCount: z.number(),
  toolErrorCount: z.number(),
  totalTokens: z.number(),
  totalCost: z.string(),
  totalCostUsd: z.number(),
  traceCount: z.number(),
  sampleTraceIds: z.array(z.string()),
  firstInputPreview: z.string().nullable(),
  lastOutputPreview: z.string().nullable(),
  flow: z.array(z.string()),
  toolNames: z.array(z.string()),
  user: z
    .object({
      email: z.string().nullable(),
      username: z.string().nullable(),
    })
    .nullable(),
});

export const searchAIConversationsOutputSchema = z.object({
  organizationSlug: z.string(),
  searchUrl: z.string().url(),
  count: z.number(),
  nextCursor: z.string().nullable(),
  conversations: z.array(aiConversationSearchResultSchema),
});

type SearchAIConversationsOutput = z.infer<
  typeof searchAIConversationsOutputSchema
>;

function normalizeList<T>(value: T | T[] | null | undefined): T[] | undefined {
  if (value == null) {
    return undefined;
  }
  return Array.isArray(value) ? value : [value];
}

async function resolveProjectIds({
  apiService,
  organizationSlug,
  project,
  constrainedProjectSlug,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  project?: string | string[] | undefined;
  constrainedProjectSlug?: string | null | undefined;
}): Promise<string[] | undefined> {
  if (constrainedProjectSlug) {
    const constrainedProject = await apiService.getProject({
      organizationSlug,
      projectSlugOrId: constrainedProjectSlug,
    });
    return [String(constrainedProject.id)];
  }

  const projects = normalizeList(project);
  if (!projects || projects.length === 0) {
    return undefined;
  }

  return await Promise.all(
    projects.map(async (projectSlugOrId) => {
      if (projectSlugOrId === "-1" || isNumericId(projectSlugOrId)) {
        return projectSlugOrId;
      }
      const resolvedProject = await apiService.getProject({
        organizationSlug,
        projectSlugOrId,
      });
      return String(resolvedProject.id);
    }),
  );
}

function previewText(value: string | null): string | null {
  if (value == null || value.length <= PREVIEW_LENGTH) {
    return value;
  }
  return `${value.slice(0, PREVIEW_LENGTH - 3)}...`;
}

function formatLLMCost(cost: number): string {
  if (cost === 0) {
    return "—";
  }
  if (cost > 0 && cost < 0.01) {
    return "<$0.01";
  }
  return usdFormatter.format(cost);
}

// The API sums float costs, so trim the float noise (0.6260719999999997).
function roundUsd(cost: number): number {
  return Math.round(cost * 1e6) / 1e6;
}

function projectUser(user: AIConversationSummary["user"]) {
  if (!user) {
    return null;
  }
  return {
    email: user.email,
    username: user.username,
  };
}

/**
 * Builds the stable structuredContent projection returned by the search tool.
 */
function buildArtifact(
  apiService: SentryApiService,
  organizationSlug: string,
  conversations: AIConversationSummary[],
  issuesByConversation: Map<string, ConversationIssues>,
  nextCursor: string | null,
  searchUrl: string,
): SearchAIConversationsOutput {
  return {
    organizationSlug,
    searchUrl,
    count: conversations.length,
    nextCursor,
    conversations: conversations.map((conversation) => {
      const {
        conversationId,
        title,
        flow,
        errors,
        llmCalls,
        toolCalls,
        totalTokens,
        totalCost,
        startTimestamp,
        endTimestamp,
        traceCount,
        traceIds,
        firstInput,
        lastOutput,
        user,
        toolNames,
        toolErrors,
      } = conversation;

      return {
        conversationId,
        title,
        flow,
        errors,
        ...issuesByConversation.get(conversationId),
        aiCallCount: llmCalls,
        toolCallCount: toolCalls,
        totalTokens,
        totalCost: formatLLMCost(totalCost),
        totalCostUsd: roundUsd(totalCost),
        startTimestamp,
        endTimestamp,
        traceCount,
        sampleTraceIds: traceIds.slice(0, TRACE_ID_SAMPLE_SIZE),
        firstInputPreview: previewText(firstInput),
        lastOutputPreview: previewText(lastOutput),
        user: projectUser(user),
        toolNames,
        toolErrorCount: toolErrors,
        url: apiService.getAIConversationUrl(organizationSlug, conversationId),
        durationMs: endTimestamp - startTimestamp,
      };
    }),
  };
}

export default defineTool({
  name: "search_agent_conversations",
  title: "Search Agent Conversations",
  skills: ["inspect", "triage", "seer"],
  requiredScopes: ["event:read", "project:read"],
  description:
    "Search Sentry agent conversations (formerly AI conversations): one summary row per LLM agent conversation with title, cost, tokens, call counts, issues, and previews. For one conversation's transcript, use get_agent_conversation_details.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    query: z
      .string()
      .trim()
      .optional()
      .describe(
        'Sentry search on spans. A conversation matches if any span does; AND terms can match different spans. Totals take comparisons: `conversation.toolErrors:>0`. E.g. `user.email:a@b.co`, `gen_ai.conversation.id:"c1"`, `gen_ai.tool.name:x`, `app.tenant:acme`.',
      ),
    project: z
      .union([ParamProjectSlug, z.array(ParamProjectSlug).min(1)])
      .optional()
      .describe("Project slug or numeric project ID, or an array of projects."),
    environment: z
      .union([
        z.string().trim().min(1),
        z.array(z.string().trim().min(1)).min(1),
      ])
      .optional()
      .describe("Environment name, or an array of environments."),
    period: ParamPeriod.default("30d").describe(
      "Relative time window, e.g. `24h` or `7d`. Conversations are searchable for the last 30 days.",
    ),
    start: z
      .string()
      .trim()
      .optional()
      .describe(
        "Start of the search window; requires end and overrides period.",
      ),
    end: z
      .string()
      .trim()
      .optional()
      .describe("End of the search window; requires start."),
    sort: z
      .enum(SORT_OPTIONS)
      .optional()
      .describe(
        "Field to sort by; prefix `-` for descending. Omit for most recent first.",
      ),
    cursor: z
      .string()
      .trim()
      .optional()
      .describe("Pagination cursor from a previous response."),
    limit: z.number().int().min(1).max(100).default(10),
    regionUrl: ParamRegionUrl.optional(),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: searchAIConversationsOutputSchema,
  async handler(params, context: ServerContext) {
    if ((params.start && !params.end) || (!params.start && params.end)) {
      throw new UserInputError("`start` and `end` must be provided together.");
    }
    const requestedPeriod = params.period;

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const organizationSlug = params.organizationSlug;

    setTargetTagsAndAttributes({ organizationSlug });

    const projectIds = await resolveProjectIds({
      apiService,
      organizationSlug,
      project: params.project,
      constrainedProjectSlug: context.constraints.projectSlug,
    });
    const statsPeriod =
      params.start || params.end ? undefined : requestedPeriod;

    const { conversations, nextCursor } =
      await apiService.searchAIConversations({
        organizationSlug,
        query: params.query,
        project: projectIds,
        environment: params.environment,
        statsPeriod,
        start: params.start,
        end: params.end,
        sort: params.sort,
        limit: params.limit,
        cursor: params.cursor,
      });

    const searchUrl = apiService.getAIConversationsUrl(organizationSlug, {
      query: params.query,
      project: projectIds,
      environment: params.environment,
      statsPeriod,
      start: params.start,
      end: params.end,
      sort: params.sort,
    });

    const issuesByConversation = await findConversationIssues({
      apiService,
      organizationSlug,
      conversations: conversations
        .filter((conversation) => conversation.errors > 0)
        .map(({ conversationId, traceIds }) => ({ conversationId, traceIds })),
      projectId: context.constraints.projectSlug ? projectIds?.[0] : undefined,
      statsPeriod,
      start: params.start,
      end: params.end,
    });

    const artifact = buildArtifact(
      apiService,
      organizationSlug,
      conversations,
      issuesByConversation,
      nextCursor,
      searchUrl,
    );

    return structuredResult(artifact);
  },
});
