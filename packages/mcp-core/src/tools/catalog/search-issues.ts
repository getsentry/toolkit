import { getActiveSpan } from "@sentry/core";
import {
  type RewrittenSearchQuery,
  rewriteSearchQuery,
  SearchQueryError,
} from "@sentry/toolkit-core/search-query";
import { z } from "zod";
import {
  SEARCH_ISSUES_PERIOD_VALUES,
  type SearchIssuesPeriodValue,
} from "../../constants";
import { ApiValidationError } from "../../api-client";
import { UserInputError } from "../../errors";
import { hasAgentProvider } from "../../internal/agents/provider-factory";
import { withProviderFallback } from "../../internal/agents/provider-fallback";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { isNumericId, validateSlugOrId } from "../../utils/slug-validation";
import { translateIssuesWithSeer } from "../support/search-events/seer";
import {
  formatSearchSuggestion,
  formatUntranslatedQueryNote,
  looksLikeSentrySearchSyntax,
  suggestWithAgent,
} from "../support/search-events/utils";
import { searchIssuesAgent } from "../support/search-issues/agent";
import {
  buildIssueResults,
  ISSUE_SORTS,
  type IssueSort,
  searchIssuesOutputSchema,
} from "../support/search-issues/results";

const ProjectSlugOrIdSchema = z.string().trim().superRefine(validateSlugOrId);

function isIssueSort(value: string): value is IssueSort {
  return (ISSUE_SORTS as readonly string[]).includes(value);
}

function isSearchIssuesPeriod(value: string): value is SearchIssuesPeriodValue {
  return (SEARCH_ISSUES_PERIOD_VALUES as readonly string[]).includes(value);
}

/**
 * Rewrite a query into syntax the issues endpoint accepts.
 *
 * The endpoint rejects AND/OR and has no grouping. Runs after the optional
 * agent repair, so it also covers sessions without an agent provider.
 */
function rewriteIssueQuery(query: string): RewrittenSearchQuery {
  try {
    return rewriteSearchQuery(query, { issueSearch: true });
  } catch (error) {
    if (error instanceof SearchQueryError) {
      throw new UserInputError(`${error.message}\n\nSentry query: ${query}`, {
        cause: error,
      });
    }
    throw error;
  }
}

function buildIssueSearchRepairPrompt(params: {
  query: string;
  sort: IssueSort;
  problem?: string | undefined;
}): string {
  return [
    ...(params.problem
      ? [
          "Suggest a fix for this Sentry issue search request. The suggestion is shown to the caller and is not run.",
          params.problem,
          "Change only what would fix that. Keep every other filter exactly as written.",
        ]
      : ["Fix this Sentry issue search request."]),
    "The query may be natural language, Sentry issue search syntax, or a mix of both.",
    "Explicit Sentry search terms are authoritative. A token in field:value syntax must be preserved exactly unless Sentry would reject that specific token.",
    "Magic values in explicit syntax, such as me and latest, are valid and must be preserved.",
    "Do not remove, replace, broaden, simplify, or canonicalize valid explicit filters.",
    "Only translate natural-language words around explicit filters, add missing filters that are clearly requested, or correct syntax that would fail.",
    "Sort may be corrected when the requested sort conflicts with the user's intent, but sort must stay out of the query string.",
    "",
    `User query: ${params.query}`,
    "Current parameters:",
    JSON.stringify({ sort: params.sort }, null, 2),
  ].join("\n");
}

export default defineTool({
  name: "search_issues",
  title: "Search Issues",
  skills: ["inspect", "triage", "seer"], // Available in inspect, triage, and seer skills
  requiredScopes: ["event:read"],
  description:
    "Search Sentry issues (grouped errors, crashes, and user feedback) and list them with status, occurrences, users impacted, assignee, and first and last seen. Accepts natural language or Sentry issue search syntax. For individual events, counts, or aggregates, use search_errors, search_logs, or search_traces.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    query: z
      .string()
      .trim()
      .default("is:unresolved")
      .describe(
        "Natural language or Sentry issue search syntax, e.g. `is:unresolved level:error firstSeen:-24h assigned:me release:latest environment:production issue.priority:high issue.category:feedback userCount:>100`.",
      ),
    sort: z
      .enum(["date", "freq", "new", "user", "recommended"])
      .default("date")
      .describe(
        "date: last seen; freq: event count; new: first seen; user: user count; recommended: Sentry's priority ranking.",
      ),
    projectSlugOrId: ProjectSlugOrIdSchema.nullable()
      .default(null)
      .describe("The project slug or numeric ID."),
    regionUrl: ParamRegionUrl.nullable().default(null),
    limit: z
      .number()
      .min(1)
      .max(100)
      .default(10)
      .describe("Maximum issues to return."),
    period: z
      .enum(SEARCH_ISSUES_PERIOD_VALUES)
      .default("30d")
      .describe("Only issues with activity in this window."),
    includeExplanation: z
      .boolean()
      .default(false)
      .describe("Return how the query was translated or repaired."),
  },
  outputSchema: searchIssuesOutputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });

    setTargetTagsAndAttributes(params);

    let query: string;
    let sort: IssueSort;
    let period = params.period;
    let explanation: string | undefined;
    // Set only when the query ran as-is; shown when it then matches nothing.
    let untranslatedQueryNote: string | null = null;

    let projectId: string | undefined;
    if (params.projectSlugOrId) {
      const projectSlugOrId = ProjectSlugOrIdSchema.parse(
        params.projectSlugOrId,
      );
      if (isNumericId(projectSlugOrId)) {
        projectId = projectSlugOrId;
      } else {
        const project = await apiService.getProject({
          organizationSlug: params.organizationSlug,
          projectSlugOrId,
        });
        projectId = String(project.id);
      }
    }

    const runAgent = async (problem?: string) =>
      (
        await searchIssuesAgent({
          query: buildIssueSearchRepairPrompt({
            query: params.query,
            sort: params.sort,
            problem,
          }),
          organizationSlug: params.organizationSlug,
          apiService,
          projectId,
        })
      ).result;

    // A query that uses Sentry syntax runs as written and is never
    // rewritten. When Sentry rejects it or it matches nothing, the agent only
    // suggests a fix, which the caller can choose to run.
    const runAsWritten = looksLikeSentrySearchSyntax(params.query, "issues");
    const suggestFix = async (problem: string): Promise<string | null> => {
      if (!runAsWritten || !hasAgentProvider()) {
        return null;
      }
      const suggestion = await suggestWithAgent("search_issues.suggest", () =>
        runAgent(problem),
      );
      return formatSearchSuggestion({
        ran: { query, sort },
        suggestion: suggestion && {
          query: suggestion.query,
          sort: suggestion.sort ?? undefined,
        },
        dataset: "issues",
      });
    };

    // Seer only sees the natural language query, so skip it for Sentry syntax.
    const seerTranslation =
      !params.query || runAsWritten
        ? null
        : await translateIssuesWithSeer({
            apiService,
            organizationSlug: params.organizationSlug,
            projectId,
            query: params.query,
          });

    if (runAsWritten) {
      query = params.query;
      sort = params.sort;
    } else if (seerTranslation) {
      query = seerTranslation.query;
      sort = isIssueSort(seerTranslation.sort)
        ? seerTranslation.sort
        : params.sort;
      // Seer sets a period only when the query asks for one.
      if (isSearchIssuesPeriod(seerTranslation.statsPeriod)) {
        period = seerTranslation.statsPeriod;
      }
      explanation = seerTranslation.explanation;
    } else if (hasAgentProvider()) {
      // Agent mode: translate natural language. If the optional AI provider
      // is unavailable, preserve the original query and continue.
      const translatedQuery = await withProviderFallback<
        Awaited<ReturnType<typeof runAgent>>
      >({
        operation: "search_issues.rewrite",
        fallback: () => ({
          query: params.query,
          sort: params.sort,
          explanation: "",
        }),
        run: () => runAgent(),
      });
      query = translatedQuery.query;
      sort = translatedQuery.sort || params.sort;
      explanation = translatedQuery.explanation;
    } else {
      // Direct mode: use Sentry query syntax params as-is
      query = params.query;
      sort = params.sort;
      untranslatedQueryNote = formatUntranslatedQueryNote(
        params.query,
        "is:unresolved level:error",
        "issues",
      );
    }

    const rewritten = rewriteIssueQuery(query);
    query = rewritten.query;

    let issues: Awaited<ReturnType<typeof apiService.listIssues>>;
    try {
      issues = await apiService.listIssues({
        organizationSlug: params.organizationSlug,
        projectId,
        query,
        sortBy: sort,
        limit: params.limit,
        statsPeriod: period,
      });
    } catch (error) {
      if (!(error instanceof ApiValidationError)) {
        throw error;
      }
      const suggestion = await suggestFix(
        `Sentry rejected it as written: ${error.toUserMessage()}`,
      );
      if (!suggestion) {
        throw error;
      }
      throw new UserInputError(`${error.toUserMessage()}\n\n${suggestion}`, {
        cause: error,
      });
    }
    const emptySuggestion =
      issues.length === 0
        ? await suggestFix(
            "It ran as written and matched no issues. If a filter key or value looks wrong for issue search, such as a misspelled key or a value in the wrong format, suggest a corrected query. Otherwise return the query unchanged.",
          )
        : null;

    getActiveSpan()?.setAttribute(
      "gen_ai.tool.call.result.count",
      issues.length,
    );

    return buildIssueResults({
      issues,
      organizationSlug: params.organizationSlug,
      inputQuery: params.query,
      query,
      sort,
      period,
      projectSlugOrId: params.projectSlugOrId ?? undefined,
      explanation: params.includeExplanation ? explanation : undefined,
      notes: [
        ...(emptySuggestion
          ? [
              `**Note:** Nothing matched the query as written. ${emptySuggestion}`,
            ]
          : []),
        ...(rewritten.notes.length > 0
          ? [`Query rewritten: ${rewritten.notes.join(" ")} Ran \`${query}\`.`]
          : []),
        ...(issues.length === 0 && untranslatedQueryNote
          ? [untranslatedQueryNote]
          : []),
      ],
      regionUrl: params.regionUrl ?? undefined,
      host: context.sentryHost,
      protocol: context.sentryProtocol,
      experimentalMode: context.experimentalMode ?? false,
      availableToolNames: context.availableToolNames,
      directToolNames: context.directToolNames,
    });
  },
});
