import { getActiveSpan } from "@sentry/core";
import { z } from "zod";
import { ApiValidationError } from "../../api-client";
import { UserInputError } from "../../errors";
import { hasAgentProvider } from "../../internal/agents/provider-factory";
import { withProviderFallback } from "../../internal/agents/provider-fallback";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { ensureIssueWithinProjectConstraint } from "../../internal/tool-helpers/issue";
import {
  ParamOrganizationSlug,
  ParamPeriod,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { searchIssueEventsAgent } from "../support/search-issue-events/agent";
import { RECOMMENDED_FIELDS } from "../support/search-issue-events/config";
import {
  buildIssueEventResults,
  searchIssueEventsOutputSchema,
} from "../support/search-issue-events/results";
import {
  formatSearchSuggestion,
  looksLikeSentrySearchSyntax,
  suggestWithAgent,
  timeRangeFromTimestampFilters,
} from "../support/search-events/utils";
import { parseIssueParams } from "../support/search-issue-events/utils";

function buildIssueEventSearchRepairPrompt(params: {
  query?: string | undefined;
  sort?: string | undefined;
  statsPeriod?: string | undefined;
  problem?: string | undefined;
}): string {
  return [
    ...(params.problem
      ? [
          "Suggest a fix for this Sentry issue event search request. The suggestion is shown to the caller and is not run.",
          params.problem,
          "Change only what would fix that. Keep every other filter exactly as written.",
        ]
      : ["Fix this Sentry issue event search request."]),
    "The query may be natural language, Sentry event search syntax, or a mix of both.",
    "Explicit Sentry search terms are authoritative. Keep every field:value filter, negation, and OR exactly as written, even when its key is not in the issue's tag list.",
    "Do not remove, rename, broaden, or simplify explicit filters. Only translate natural-language words around them.",
    "Correct fields, sort, and time range when they conflict or would fail.",
    "",
    `User query: ${params.query || "(empty)"}`,
    "Current parameters:",
    JSON.stringify(
      {
        sort: params.sort ?? null,
        statsPeriod: params.statsPeriod ?? null,
      },
      null,
      2,
    ),
  ].join("\n");
}

export default defineTool({
  name: "search_issue_events",
  title: "Search Issue Events",
  skills: ["inspect", "triage"], // Available in inspect and triage skills
  requiredScopes: ["event:read"],
  description:
    "Search and filter the individual events (occurrences) of one Sentry issue, newest first, by environment, release, user, trace, or time. Accepts natural language or Sentry event search syntax. Use search_issues to search across issues.",
  inputSchema: {
    // Issue identification - one method required
    organizationSlug: ParamOrganizationSlug.nullable()
      .default(null)
      .describe(
        "The organization slug, from `find_organizations`. Not needed with an issue URL.",
      ),
    issueId: z
      .string()
      .optional()
      .describe(
        "The issue short ID, e.g. `PROJECT-123`. Give this or issueUrl.",
      ),
    issueUrl: z.string().url().optional().describe("The Sentry issue URL."),

    query: z
      .string()
      .trim()
      .optional()
      .describe(
        "Natural language or Sentry event search syntax, e.g. `environment:production release:1.0.0 user.email:alice@example.com trace:<id>`.",
      ),
    sort: z
      .string()
      .optional()
      .describe(
        "Sort for the Sentry link only, e.g. `-timestamp`; returned events are always newest first.",
      ),
    period: ParamPeriod.optional(),

    // Optional context parameters
    projectSlug: ParamProjectSlug.nullable()
      .default(null)
      .describe("The project slug. Helps translate project-specific tags."),
    regionUrl: ParamRegionUrl.nullable().default(null),

    // Output control
    limit: z
      .number()
      .min(1)
      .max(100)
      .default(50)
      .describe("Maximum events to return."),
    includeExplanation: z
      .boolean()
      .default(false)
      .describe("Return how the query was translated or repaired."),
  },
  outputSchema: searchIssueEventsOutputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    const { organizationSlug, issueId } = parseIssueParams({
      organizationSlug: params.organizationSlug,
      issueId: params.issueId,
      issueUrl: params.issueUrl,
    });

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });

    setTargetTagsAndAttributes({
      organizationSlug,
      projectSlug: params.projectSlug,
      issueId,
    });

    await ensureIssueWithinProjectConstraint({
      apiService,
      organizationSlug,
      issueId,
      projectSlug: context.constraints.projectSlug,
    });

    // Resolve project ID if project slug provided (for better tag discovery in NL mode)
    let projectId: string | undefined;
    if (params.projectSlug) {
      try {
        const project = await apiService.getProject({
          organizationSlug,
          projectSlugOrId: params.projectSlug,
        });
        projectId = String(project.id);
      } catch (error) {
        // Non-fatal - continue without project ID
        console.warn(`Could not resolve project ${params.projectSlug}:`, error);
      }
    }

    type SearchPlan = {
      query: string;
      fields: string[];
      sortParam: string;
      timeParams: { statsPeriod?: string; start?: string; end?: string };
      explanation?: string | undefined;
    };
    const runAgent = async (problem?: string) =>
      (
        await searchIssueEventsAgent({
          query: buildIssueEventSearchRepairPrompt({
            query: params.query,
            sort: params.sort,
            statsPeriod: params.period,
            problem,
          }),
          organizationSlug,
          apiService,
          projectId,
        })
      ).result;

    // The time range as written: `period`, else the bounds of absolute
    // `timestamp:` filters, so the 14d default doesn't cut them off.
    const writtenTimeParams: SearchPlan["timeParams"] =
      params.period !== undefined
        ? { statsPeriod: params.period }
        : (timeRangeFromTimestampFilters(params.query) ?? {
            statsPeriod: "14d",
          });

    const planFromAgent = (
      parsed: Awaited<ReturnType<typeof runAgent>>,
      agentQuery: string,
    ): SearchPlan => {
      if (!parsed.sort) {
        throw new UserInputError(
          `Search Issue Events Agent response missing required 'sort' parameter. Received: ${JSON.stringify(parsed, null, 2)}. The agent must specify how to sort results (e.g., '-timestamp' for newest first).`,
        );
      }
      let timeParams: SearchPlan["timeParams"];
      if (!parsed.timeRange) {
        timeParams = writtenTimeParams;
      } else if ("start" in parsed.timeRange) {
        // "since X" ranges have no end; run them until now.
        timeParams = {
          start: parsed.timeRange.start,
          end: parsed.timeRange.end ?? new Date().toISOString(),
        };
      } else {
        timeParams = { ...parsed.timeRange };
      }
      return {
        query: agentQuery,
        fields: parsed.fields.length > 0 ? parsed.fields : RECOMMENDED_FIELDS,
        sortParam: parsed.sort,
        timeParams,
        explanation: parsed.explanation,
      };
    };

    // A query that uses Sentry syntax runs as written and is never
    // rewritten. When Sentry rejects it or it matches nothing, the agent only
    // suggests a fix, which the caller can choose to run.
    const runAsWritten = looksLikeSentrySearchSyntax(params.query, "errors");

    let plan: SearchPlan;
    if (!runAsWritten && hasAgentProvider()) {
      // Agent mode: translate natural language. If the optional AI provider
      // is unavailable, execute the direct request.
      const parsed = await withProviderFallback<
        Awaited<ReturnType<typeof runAgent>>
      >({
        operation: "search_issue_events.rewrite",
        fallback: () => ({
          query: params.query ?? "",
          fields: RECOMMENDED_FIELDS,
          // Treat empty string like missing so fallback matches direct mode.
          sort: params.sort || "-timestamp",
          timeRange: { statsPeriod: params.period ?? "14d" },
          explanation: "",
        }),
        run: () => runAgent(),
      });
      plan = planFromAgent(parsed, parsed.query || "");
    } else {
      // Run the provided params as-is.
      plan = {
        query: params.query ?? "",
        fields: RECOMMENDED_FIELDS,
        // Empty string is allowed by the schema; treat it like missing.
        sortParam: params.sort || "-timestamp",
        timeParams: writtenTimeParams,
      };
    }

    // Only the query filters issue events; fields and sort shape the link.
    const suggestFix = async (problem: string): Promise<string | null> => {
      if (!runAsWritten || !hasAgentProvider()) {
        return null;
      }
      const suggestion = await suggestWithAgent(
        "search_issue_events.suggest",
        () => runAgent(problem),
      );
      return formatSearchSuggestion({
        ran: { query: plan.query },
        suggestion: suggestion && { query: suggestion.query },
        dataset: "errors",
      });
    };

    let eventsResponse: Awaited<
      ReturnType<typeof apiService.listEventsForIssue>
    >;
    try {
      eventsResponse = await apiService.listEventsForIssue({
        organizationSlug,
        issueId,
        query: plan.query,
        limit: params.limit,
        ...plan.timeParams,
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
    const { query, fields, sortParam, timeParams, explanation } = plan;

    // Generate explorer URL (include issue: prefix for the explorer)
    const explorerQuery = query
      ? `issue:${issueId} ${query}`
      : `issue:${issueId}`;
    const explorerUrl = apiService.getEventsExplorerUrl(
      organizationSlug,
      explorerQuery,
      projectId,
      "errors",
      fields,
      sortParam,
      [],
      [],
      timeParams.statsPeriod,
      timeParams.start,
      timeParams.end,
    );

    // Validate response structure
    function isValidEventArray(
      data: unknown,
    ): data is Record<string, unknown>[] {
      return (
        Array.isArray(data) &&
        data.every((item) => typeof item === "object" && item !== null)
      );
    }

    if (!isValidEventArray(eventsResponse)) {
      throw new Error(
        "Invalid event data format from Sentry API: expected array of objects",
      );
    }

    getActiveSpan()?.setAttribute(
      "gen_ai.tool.call.result.count",
      eventsResponse.length,
    );
    const emptySuggestion =
      eventsResponse.length === 0
        ? await suggestFix(
            "It ran as written and matched no events of this issue. If a filter key or value looks wrong, such as a misspelled tag or a value in the wrong format, suggest a corrected query. Otherwise return the query unchanged.",
          )
        : null;

    const naturalLanguageContext = params.query
      ? `Events in issue ${issueId}: ${params.query}`
      : `Events in issue ${issueId}`;

    return buildIssueEventResults({
      events: eventsResponse,
      organizationSlug,
      issueId,
      issueUrl: apiService.getIssueUrl(organizationSlug, issueId),
      explorerUrl,
      inputQuery: naturalLanguageContext,
      query,
      timeRange: timeParams,
      sort: sortParam,
      explanation: params.includeExplanation ? explanation : undefined,
      queryNotes: emptySuggestion
        ? [`**Note:** Nothing matched the query as written. ${emptySuggestion}`]
        : [],
      experimentalMode: context.experimentalMode ?? false,
      availableToolNames: context.availableToolNames,
      directToolNames: context.directToolNames,
    });
  },
});
