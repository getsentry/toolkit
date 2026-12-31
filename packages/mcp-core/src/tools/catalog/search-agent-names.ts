// Catalog-only agent name discovery. One spans query groups every gen_ai span
// that carries an agent name by `gen_ai.agent.name` and `gen_ai.function_id`
// (the Vercel AI SDK sends the latter), the same names Sentry's agent picker
// lists (getsentry/sentry static/app/views/insights/common/components/agentSelector.tsx).
import { z } from "zod";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { isToolAvailableInSession } from "../../internal/tool-helpers/tool-call-formatting";
import {
  ParamOrganizationSlug,
  ParamPeriod,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { isNumericId } from "../../utils/slug-validation";
import { formatEnvironmentFilter } from "@sentry/toolkit-core/search-query";

// Name groups fetched per call, most active first. The `name` filter runs on
// these, since EAP substring search on the name attributes is unreliable.
const FETCH_LIMIT = 100;
const AGENT_NAME_FIELDS = ["gen_ai.agent.name", "gen_ai.function_id"] as const;
const BASE_QUERY =
  "has:gen_ai.operation.type (has:gen_ai.agent.name OR has:gen_ai.function_id)";
const SPANS = "count()";
const RUNS = "count_if(`gen_ai.operation.type:agent`)";
const FAILED_RUNS = "failure_count_if(gen_ai.operation.type,equals,agent)";
const AI_CALLS = "count_if(`gen_ai.operation.type:ai_client`)";
const CONVERSATIONS = "count_unique(gen_ai.conversation.id)";
const TOKENS =
  "sum_if(`gen_ai.operation.type:ai_client`,gen_ai.usage.total_tokens)";
const COST =
  "sum_if(`gen_ai.operation.type:ai_client`,gen_ai.cost.total_tokens)";
const LAST_SEEN = "max(timestamp)";

const numberish = z.union([z.number(), z.string()]).nullish();
const rowsSchema = z.object({
  data: z.array(
    z.object({
      "gen_ai.agent.name": z.string().nullish(),
      "gen_ai.function_id": z.string().nullish(),
      [SPANS]: numberish,
      [RUNS]: numberish,
      [FAILED_RUNS]: numberish,
      [AI_CALLS]: numberish,
      [CONVERSATIONS]: numberish,
      [TOKENS]: numberish,
      [COST]: numberish,
      [LAST_SEEN]: numberish,
    }),
  ),
});

type Row = z.infer<typeof rowsSchema>["data"][number];

const agentNameSchema = z.object({
  name: z.string(),
  query: z.string(),
  runCount: z.number(),
  failedRunCount: z.number(),
  errorRate: z.number().nullable(),
  conversationCount: z.number(),
  aiCallCount: z.number(),
  totalTokens: z.number().nullable(),
  totalCostUsd: z.number().nullable(),
  lastSeen: z.number().nullable(),
});

export const searchAgentNamesOutputSchema = z.object({
  organizationSlug: z.string(),
  count: z.number(),
  truncated: z.boolean(),
  agents: z.array(agentNameSchema),
  notes: z.array(z.string()),
});

type AgentName = z.infer<typeof agentNameSchema>;
type Totals = {
  spanCount: number;
  runCount: number;
  failedRunCount: number;
  conversationCount: number;
  aiCallCount: number;
  totalTokens: number;
  totalCostUsd: number;
  lastSeen: number | null;
  /** Whether any LLM call span reported tokens. */
  hasTokens: boolean;
};

function toNumber(value: string | number | null | undefined): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : 0;
}

/** `max(timestamp)` comes back as Unix seconds, or as an ISO string. */
function toTimestampMs(value: string | number | null | undefined) {
  if (typeof value === "number") {
    return Math.round(value * 1000);
  }
  if (typeof value === "string") {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      return Math.round(numeric * 1000);
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function quote(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** The filter Sentry's agent picker uses: either name attribute equals the name. */
function agentFilter(name: string): string {
  return `(${AGENT_NAME_FIELDS.map((field) => `${field}:${quote(name)}`).join(" OR ")})`;
}

/**
 * Folds the (agent name, function ID) pairs into one row per name, taking
 * the agent name first, as Sentry's agent picker does. Counts and sums add
 * up exactly because each span is in one pair; distinct conversations can
 * overlap between pairs, so the largest count is kept.
 */
function foldRows(rows: Row[]): Map<string, Totals> {
  const byName = new Map<string, Totals>();
  for (const row of rows) {
    const name = row["gen_ai.agent.name"] || row["gen_ai.function_id"];
    if (!name) {
      continue;
    }
    const totals = byName.get(name) ?? {
      spanCount: 0,
      runCount: 0,
      failedRunCount: 0,
      conversationCount: 0,
      aiCallCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      lastSeen: null,
      hasTokens: false,
    };
    const lastSeen = toTimestampMs(row[LAST_SEEN]);
    byName.set(name, {
      spanCount: totals.spanCount + toNumber(row[SPANS]),
      runCount: totals.runCount + toNumber(row[RUNS]),
      failedRunCount: totals.failedRunCount + toNumber(row[FAILED_RUNS]),
      conversationCount: Math.max(
        totals.conversationCount,
        toNumber(row[CONVERSATIONS]),
      ),
      aiCallCount: totals.aiCallCount + toNumber(row[AI_CALLS]),
      totalTokens: totals.totalTokens + toNumber(row[TOKENS]),
      totalCostUsd: totals.totalCostUsd + toNumber(row[COST]),
      lastSeen:
        lastSeen === null
          ? totals.lastSeen
          : Math.max(totals.lastSeen ?? 0, lastSeen),
      hasTokens: totals.hasTokens || row[TOKENS] != null,
    });
  }
  return byName;
}

function toAgentName(name: string, totals: Totals): AgentName {
  const runCount = Math.round(totals.runCount);
  const failedRunCount = Math.round(totals.failedRunCount);
  const tokens = totals.hasTokens && totals.aiCallCount > 0;
  return {
    name,
    query: agentFilter(name),
    runCount,
    failedRunCount,
    errorRate:
      runCount > 0 ? Math.round((failedRunCount / runCount) * 1e4) / 1e4 : null,
    conversationCount: Math.round(totals.conversationCount),
    aiCallCount: Math.round(totals.aiCallCount),
    totalTokens: tokens ? Math.round(totals.totalTokens) : null,
    totalCostUsd: tokens ? Math.round(totals.totalCostUsd * 1e6) / 1e6 : null,
    lastSeen: totals.lastSeen,
  };
}

export default defineTool({
  name: "search_agent_names",
  title: "Search Agent Names",
  access: ["inspect", "triage", "seer"],
  requiredScopes: ["event:read", "project:read"],
  description:
    "List the AI agent names in Sentry (gen_ai.agent.name, or gen_ai.function_id from the Vercel AI SDK) with each agent's runs, failed runs and error rate, conversations, LLM calls, tokens, cost, and last seen. Use it to find which agent is failing, or to get exact agent names to filter agent conversations and spans by.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    project: ParamProjectSlug.optional().describe(
      "Project slug or numeric project ID; omit for every project.",
    ),
    environment: z
      .union([
        z.string().trim().min(1),
        z.array(z.string().trim().min(1)).min(1),
      ])
      .optional()
      .describe("Environment name, or an array of environments."),
    period: ParamPeriod.default("7d").describe(
      "Relative time window, e.g. `24h` or `7d`.",
    ),
    start: z
      .string()
      .trim()
      .optional()
      .describe("Start of the window; requires end and overrides period."),
    end: z
      .string()
      .trim()
      .optional()
      .describe("End of the window; requires start."),
    name: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Case-insensitive substring of the agent name, matched against the 100 most active names.",
      ),
    limit: z.number().int().min(1).max(100).default(25),
    regionUrl: ParamRegionUrl.optional(),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: searchAgentNamesOutputSchema,
  async handler(params, context: ServerContext) {
    if ((params.start && !params.end) || (!params.start && params.end)) {
      // oxlint-disable-next-line toolkit/no-handler-input-checks -- the handler uses period unless both are set, so a lone start is dropped
      throw new UserInputError("`start` and `end` must be provided together.");
    }
    const organizationSlug = params.organizationSlug;
    setTargetTagsAndAttributes({ organizationSlug });

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const project = context.constraints.projectSlug ?? params.project;
    const projectId =
      project && !isNumericId(project)
        ? String(
            (
              await apiService.getProject({
                organizationSlug,
                projectSlugOrId: project,
              })
            ).id,
          )
        : project;

    const response = await apiService.searchEvents({
      organizationSlug,
      dataset: "spans",
      query: [BASE_QUERY, formatEnvironmentFilter(params.environment)]
        .filter(Boolean)
        .join(" "),
      fields: [
        ...AGENT_NAME_FIELDS,
        SPANS,
        RUNS,
        FAILED_RUNS,
        AI_CALLS,
        CONVERSATIONS,
        TOKENS,
        COST,
        LAST_SEEN,
      ],
      sort: `-${SPANS}`,
      limit: FETCH_LIMIT,
      projectId,
      ...(params.start && params.end
        ? { start: params.start, end: params.end }
        : { statsPeriod: params.period }),
    });
    const rows = rowsSchema.parse(response).data;
    const searchedAll = rows.length < FETCH_LIMIT;

    const needle = params.name?.toLowerCase();
    const matches = [...foldRows(rows)]
      .filter(([name]) => !needle || name.toLowerCase().includes(needle))
      .sort(
        ([nameA, a], [nameB, b]) =>
          b.runCount - a.runCount ||
          b.spanCount - a.spanCount ||
          nameA.localeCompare(nameB),
      )
      .map(([name, totals]) => toAgentName(name, totals));
    const agents = matches.slice(0, params.limit);

    const notes: string[] = [];
    const window =
      params.start && params.end
        ? `from ${params.start} to ${params.end}`
        : `in the last ${params.period}`;
    if (agents.length === 0) {
      notes.push(
        rows.length === 0
          ? `No spans ${window} carry an agent name (\`gen_ai.agent.name\` or \`gen_ai.function_id\`). Widen \`period\`, or check \`project\` and \`environment\`.`
          : `No agent name ${window} contains \`${params.name}\`. Omit \`name\` to list every agent.`,
      );
    }
    if (matches.length > agents.length) {
      notes.push(
        `Showing ${agents.length} of ${matches.length} agent names. Raise \`limit\` (up to 100) or narrow with \`name\`.`,
      );
    }
    if (!searchedAll) {
      notes.push(
        `Only the ${FETCH_LIMIT} most active name groups ${window} were read, so quieter agents may be missing. Narrow \`project\`, \`environment\`, or the time window.`,
      );
    }
    const untokened = agents.find(
      (agent) => agent.runCount > 0 && agent.totalTokens === null,
    );
    if (untokened) {
      notes.push(
        `Tokens and cost come from LLM call spans that carry the agent name. They are null where none do, such as for \`${untokened.name}\`.`,
      );
    }
    const unthreaded = agents.find(
      (agent) => agent.runCount > 0 && agent.conversationCount === 0,
    );
    if (unthreaded) {
      notes.push(
        `Some agents, such as \`${unthreaded.name}\`, have runs but no \`gen_ai.conversation.id\`, so agent conversation search does not list their runs.`,
      );
    }
    if (
      agents.length > 0 &&
      isToolAvailableInSession(
        "search_agent_conversations",
        context.availableToolNames,
      )
    ) {
      notes.push(
        "Each agent's `query` is the search filter for its spans. Pass it as the `query` of search_agent_conversations to list that agent's conversations.",
      );
    }

    return structuredResult({
      organizationSlug,
      count: agents.length,
      truncated: matches.length > agents.length || !searchedAll,
      agents,
      notes,
    });
  },
});
