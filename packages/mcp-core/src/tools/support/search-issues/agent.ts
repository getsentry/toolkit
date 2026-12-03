import { z } from "zod";
import type { SentryApiService } from "../../../api-client";
import {
  callEmbeddedAgent,
  type ToolCall,
} from "../../../internal/agents/callEmbeddedAgent";
import { createDatasetFieldsTool } from "../../../internal/agents/tools/dataset-fields";
import { createWhoamiTool } from "../../../internal/agents/tools/whoami";
import { hasAgentProvider } from "../../../internal/agents/provider-factory";
import {
  formatSearchSuggestion,
  suggestWithAgent,
} from "../search-events/utils";
import { systemPrompt } from "./config";
import type { IssueSort } from "./results";

// .default("") on explanation is safe because structuredOutputs: false is set via providerOptions.
// If structuredOutputs is re-enabled, remove .default() calls (OpenAI requires all fields in 'required').
// Tracking: https://github.com/getsentry/sentry-mcp/issues/623
export const searchIssuesAgentOutputSchema = z.object({
  query: z.string().describe("The Sentry issue search query"),
  sort: z
    .enum(["date", "freq", "new", "user", "recommended"])
    .nullable()
    .describe("How to sort the results"),
  explanation: z
    .string()
    .default("")
    .describe("Brief explanation of how you translated this query."),
});

export interface SearchIssuesAgentOptions {
  query: string;
  organizationSlug: string;
  apiService: SentryApiService;
  projectId?: string | undefined;
}

/**
 * Search issues agent: builds a Sentry issue search query. search_issues uses
 * it only to suggest a fix, through `suggestSearchIssuesFix`.
 * Returns the query and the tool calls the agent made.
 */
export async function searchIssuesAgent(
  options: SearchIssuesAgentOptions,
): Promise<{
  result: z.output<typeof searchIssuesAgentOutputSchema>;
  toolCalls: ToolCall[];
}> {
  // Provider check happens in callEmbeddedAgent via getAgentProvider()
  // Create tools pre-bound with the provided API service and organization
  return await callEmbeddedAgent({
    system: systemPrompt,
    prompt: options.query,
    tools: {
      issueFields: createDatasetFieldsTool({
        apiService: options.apiService,
        organizationSlug: options.organizationSlug,
        dataset: "search_issues",
        projectId: options.projectId,
      }),
      whoami: createWhoamiTool({ apiService: options.apiService }),
    },
    schema: searchIssuesAgentOutputSchema,
    abortSignal: options.apiService.signal,
  });
}

/**
 * Ask the agent for a fix to an issue search that ran as written and that
 * Sentry rejected or that matched nothing. Returns the hint to show the
 * caller, or null when there is no agent or the suggestion would not help.
 * The suggestion never runs.
 */
export async function suggestSearchIssuesFix(options: {
  query: string;
  sort: IssueSort;
  problem: string;
  organizationSlug: string;
  apiService: SentryApiService;
  projectId?: string | undefined;
}): Promise<string | null> {
  if (!hasAgentProvider()) {
    return null;
  }
  const suggestion = await suggestWithAgent(
    "search_issues.suggest",
    async () =>
      (
        await searchIssuesAgent({
          query: [
            "Suggest a fix for this Sentry issue search request. The suggestion is shown to the caller and is not run.",
            options.problem,
            "Change only what would fix that. Keep every other filter exactly as written.",
            "Magic values in explicit syntax, such as me and latest, are valid and must be preserved.",
            "Do not remove, replace, broaden, simplify, or canonicalize valid explicit filters.",
            "Sort must stay out of the query string.",
            "",
            `Query: ${options.query || "(empty)"}`,
            "Current parameters:",
            JSON.stringify({ sort: options.sort }, null, 2),
          ].join("\n"),
          organizationSlug: options.organizationSlug,
          apiService: options.apiService,
          projectId: options.projectId,
        })
      ).result,
  );
  return formatSearchSuggestion({
    ran: { query: options.query, sort: options.sort },
    suggestion: suggestion && {
      query: suggestion.query,
      sort: suggestion.sort ?? undefined,
    },
    dataset: "issues",
  });
}
