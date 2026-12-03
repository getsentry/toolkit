import { z } from "zod";
import type { SentryApiService } from "../../../api-client";
import {
  callEmbeddedAgent,
  type ToolCall,
} from "../../../internal/agents/callEmbeddedAgent";
import { createDatasetFieldsTool } from "../../../internal/agents/tools/dataset-fields";
import { createOtelLookupTool } from "../../../internal/agents/tools/otel-semantics";
import { createWhoamiTool } from "../../../internal/agents/tools/whoami";
import { hasAgentProvider } from "../../../internal/agents/provider-factory";
import {
  PUBLIC_EVENTS_DATASETS,
  type PublicEventsDataset,
} from "../../../utils/events-datasets";
import { systemPrompt } from "./config";
import { EVENT_QUERY_DESCRIPTIONS, EVENT_SEARCH_SYNTAX } from "./search-syntax";
import {
  createDatasetAttributesTool,
  createValidateEventsSearchTool,
  formatSearchSuggestion,
  type SearchSuggestion,
  suggestWithAgent,
} from "./utils";

const SEARCH_EVENTS_DATASETS = [...PUBLIC_EVENTS_DATASETS, "replays"] as const;
const successfulValidateSearchOutputSchema = z.object({
  result: z.object({ valid: z.literal(true) }),
});

export function hasSuccessfulSearchValidation(
  toolResults: readonly { toolName: string; output: unknown }[],
): boolean {
  // A step may validate several candidates; any successful one qualifies.
  return toolResults.some(
    ({ toolName, output }) =>
      toolName === "validateSearch" &&
      successfulValidateSearchOutputSchema.safeParse(output).success,
  );
}

// .default("") on explanation is safe because structuredOutputs: false is set via providerOptions.
// If structuredOutputs is re-enabled, remove .default() calls (OpenAI requires all fields in 'required').
// Tracking: https://github.com/getsentry/sentry-mcp/issues/623
export const searchEventsAgentOutputSchema = z
  .object({
    dataset: z
      .enum(SEARCH_EVENTS_DATASETS)
      .describe("Which dataset to use for the query"),
    query: z.string().describe("The Sentry query string for filtering results"),
    fields: z
      .array(z.string())
      .describe("Array of field names to return in results."),
    sort: z.string().describe("Sort parameter for results."),
    environment: z
      .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
      .nullable()
      .default(null)
      .describe(
        "Environment filter for replays only, when requested. Otherwise null; non-replay filters belong in query.",
      ),
    timeSeries: z
      .object({
        yAxis: z
          .string()
          .describe(
            "The aggregate to plot over time, e.g. 'count()', 'count_unique(user)', 'sum(span.duration)'.",
          ),
        interval: z
          .string()
          .nullable()
          .default(null)
          .describe(
            "Bucket size like '1h' or '1d'. Set ONLY when the user names a granularity (e.g. 'per hour' -> '1h'); otherwise null so Sentry picks a sensible bucket for the time range.",
          ),
      })
      .nullable()
      .default(null)
      .describe(
        "Set ONLY when the user wants a metric OVER TIME (e.g. 'per hour', 'per day', 'trend', 'over time'). Otherwise leave null and return a normal query. The interval is decided here, never required from the caller.",
      ),
    timeRange: z
      .union([
        z.object({
          statsPeriod: z
            .string()
            .describe("Relative time period like '1h', '24h', '7d'"),
        }),
        z.object({
          start: z.string().describe("ISO 8601 start time"),
          end: z.string().describe("ISO 8601 end time"),
        }),
        z.null(),
      ])
      .describe(
        "Time range for filtering events. Use either statsPeriod for relative time or start/end for absolute time.",
      ),
    explanation: z
      .string()
      .default("")
      .describe("Brief explanation of how you translated this query."),
  })
  .refine(
    (data) => {
      if (data.dataset === "replays") {
        return true;
      }

      // Timeseries requests use yAxis/interval, not sort-in-fields.
      if (data.timeSeries) {
        return true;
      }

      // Only validate if both sort and fields are present
      if (!data.sort || data.fields.length === 0) {
        return true;
      }

      // Extract the field name from sort parameter (e.g., "-timestamp" -> "timestamp", "-count()" -> "count()")
      const sortField = data.sort.startsWith("-")
        ? data.sort.substring(1)
        : data.sort;

      // Check if sort field is in fields array
      return data.fields.includes(sortField);
    },
    {
      message:
        "Sort field must be included in the fields array. Sentry requires that any field used for sorting must also be explicitly selected. Add the sort field to the fields array or choose a different sort field that's already included.",
    },
  );

export interface SearchEventsAgentOptions {
  query: string;
  organizationSlug: string;
  apiService: SentryApiService;
  projectId?: string | undefined;
  /**
   * The org's real environment names, used to ground the prompt. When omitted
   * the agent fetches them itself; the search_events tool passes a pre-fetched
   * list so the same call is reused for post-agent validation.
   */
  environmentNames?: string[];
}

// Above this many environments we omit the names to bound prompt size. The
// environment filtering instructions still apply without the list.
const MAX_INLINE_ENVIRONMENTS = 100;

/**
 * Append the organization's real environment names to the system prompt.
 *
 * Without this the model invents `environment` values (e.g. `":null"`, `".*"`)
 * that Sentry rejects, burning the step budget and producing no output — the top
 * source of search_events failures. Grounding it lets the model pick a real one
 * or omit the field.
 */
export function buildSystemPromptWithEnvironments(
  base: string,
  environmentNames: string[],
): string {
  const rule =
    "Filter by environment only when requested. Use query filters for non-replays; reserve `environment` for replays and set it to null otherwise. Never invent values; grouping or availability alone does not request a filter.";
  if (environmentNames.length === 0) {
    return `${base}\n\n## Environment filters\n${rule}`;
  }
  if (environmentNames.length <= MAX_INLINE_ENVIRONMENTS) {
    const list = environmentNames
      .map((name) => JSON.stringify(name))
      .join(", ");
    return `${base}\n\n## Available environments\nVisible environments: ${list}. Hidden environments may be absent.\n${rule}`;
  }
  return `${base}\n\n## Environments\n${environmentNames.length} visible environments (list omitted). ${rule}`;
}

/**
 * Best-effort fetch of the org's environment names (scoped to the project when
 * known). Failures are non-fatal — callers still run, just without grounding.
 */
export async function fetchEnvironmentNames(options: {
  apiService: SentryApiService;
  organizationSlug: string;
  projectId?: string | undefined;
}): Promise<string[]> {
  try {
    const environments = await options.apiService.listEnvironments({
      organizationSlug: options.organizationSlug,
      projectId: options.projectId,
    });
    return environments
      .map((environment) => environment.name)
      .filter((name) => name.length > 0);
  } catch {
    return [];
  }
}

/**
 * Search events agent: builds a Sentry event search request. The search tools
 * use it only to suggest a fix, through `suggestSearchEventsFix`.
 * Returns the request and the tool calls the agent made.
 */
export async function searchEventsAgent(
  options: SearchEventsAgentOptions,
): Promise<{
  result: z.output<typeof searchEventsAgentOutputSchema>;
  toolCalls: ToolCall[];
}> {
  // Provider check happens in callEmbeddedAgent via getAgentProvider()
  // Create tools pre-bound with the provided API service and organization
  const datasetAttributesTool = createDatasetAttributesTool({
    apiService: options.apiService,
    organizationSlug: options.organizationSlug,
    projectId: options.projectId,
  });
  const validateSearchTool = createValidateEventsSearchTool({
    apiService: options.apiService,
    organizationSlug: options.organizationSlug,
    projectId: options.projectId,
  });
  const otelLookupTool = createOtelLookupTool();
  const replayFieldsTool = createDatasetFieldsTool({
    apiService: options.apiService,
    organizationSlug: options.organizationSlug,
    dataset: "replays",
    projectId: options.projectId,
  });
  const whoamiTool = createWhoamiTool({ apiService: options.apiService });

  // Ground the agent in the org's real environments so it stops inventing
  // invalid `environment` values (the top cause of no-output failures). The
  // tool passes a pre-fetched list; fall back to fetching for standalone callers.
  const environmentNames =
    options.environmentNames ?? (await fetchEnvironmentNames(options));

  // Use callEmbeddedAgent to translate the query with tool call capture
  return await callEmbeddedAgent({
    system: buildSystemPromptWithEnvironments(systemPrompt, environmentNames),
    prompt: options.query,
    tools: {
      datasetAttributes: datasetAttributesTool,
      validateSearch: validateSearchTool,
      replayFields: replayFieldsTool,
      otelSemantics: otelLookupTool,
      whoami: whoamiTool,
    },
    schema: searchEventsAgentOutputSchema,
    isReadyToFinalize: ({ toolResults }) =>
      hasSuccessfulSearchValidation(toolResults),
    abortSignal: options.apiService.signal,
  });
}

interface SearchEventsSuggestionRequest {
  ran: SearchSuggestion;
  dataset: PublicEventsDataset | "replays";
  problem: string;
  statsPeriod?: string | undefined;
  environment?: string | string[] | null | undefined;
}

/**
 * The prompt that asks the agent to fix an event search request. Exported so
 * evals score the same prompt the tools send.
 */
export function buildSearchEventsSuggestionPrompt({
  ran,
  dataset,
  problem,
  statsPeriod,
  environment,
}: SearchEventsSuggestionRequest): string {
  return [
    "Suggest a fix for this Sentry event search request. The suggestion is shown to the caller and is not run.",
    problem,
    "Change only what would fix that. Keep every other filter, field, and sort exactly as written.",
    `The dataset is fixed to ${dataset}. Keep dataset=${dataset}.`,
    ...(dataset === "replays"
      ? []
      : [
          `Write the query in the syntax the tool teaches callers. ${EVENT_SEARCH_SYNTAX} ${EVENT_QUERY_DESCRIPTIONS[dataset]}`,
        ]),
    "Treat the query's filters as authoritative unless validateSearch proves a field is invalid.",
    "Never replace a structured field filter with message/log.body/full-text matching. If no valid attribute exists for an explicit field:value filter, keep the field and let validation fail.",
    "For spans, logs, and metrics, use datasetAttributes to discover likely fields with substringMatch, query, and attributeTypes before dropping or renaming explicit fields.",
    "A broad datasetAttributes result may be truncated, so absence from that preview does not prove an explicit field is invalid.",
    "For non-replay datasets, call validateSearch on the suggested request before returning.",
    "",
    `Query: ${ran.query || "(empty)"}`,
    "Current parameters:",
    JSON.stringify(
      {
        dataset,
        fields: ran.fields ?? null,
        sort: ran.sort ?? null,
        statsPeriod: statsPeriod ?? null,
        environment: environment ?? null,
      },
      null,
      2,
    ),
  ].join("\n");
}

/**
 * Ask the agent for a fix to an event search that ran as written and that
 * Sentry rejected or that matched nothing. Returns the hint to show the
 * caller, or null when there is no agent or the suggestion would not help.
 * The suggestion never runs.
 */
export async function suggestSearchEventsFix(
  options: SearchEventsSuggestionRequest & {
    organizationSlug: string;
    apiService: SentryApiService;
    projectId?: string | undefined;
    environmentNames: string[];
  },
): Promise<string | null> {
  if (!hasAgentProvider()) {
    return null;
  }
  const suggestion = await suggestWithAgent(
    "search_events.suggest",
    async () =>
      (
        await searchEventsAgent({
          query: buildSearchEventsSuggestionPrompt(options),
          organizationSlug: options.organizationSlug,
          apiService: options.apiService,
          projectId: options.projectId,
          environmentNames: options.environmentNames,
        })
      ).result,
  );
  return formatSearchSuggestion({
    ran: options.ran,
    suggestion,
    dataset: options.dataset,
  });
}
