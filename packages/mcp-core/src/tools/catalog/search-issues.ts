import { getActiveSpan } from "@sentry/core";
import {
  type RewrittenSearchQuery,
  rewriteSearchQuery,
  SearchQueryError,
} from "@sentry/toolkit-core/search-query";
import { z } from "zod";
import { SEARCH_ISSUES_PERIOD_VALUES } from "../../constants";
import { ApiValidationError } from "../../api-client";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { isNumericId, validateSlugOrId } from "../../utils/slug-validation";
import { formatLiteralTextQueryNote } from "../support/search-events/utils";
import { suggestSearchIssuesFix } from "../support/search-issues/agent";
import {
  buildIssueResults,
  searchIssuesOutputSchema,
} from "../support/search-issues/results";

const ProjectSlugOrIdSchema = z.string().trim().superRefine(validateSlugOrId);

/**
 * Rewrite a query into syntax the issues endpoint accepts.
 *
 * The endpoint rejects AND/OR and has no grouping.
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

export default defineTool({
  name: "search_issues",
  title: "Search Issues",
  skills: ["inspect", "triage", "seer"], // Available in inspect, triage, and seer skills
  requiredScopes: ["event:read"],
  description:
    "Search Sentry issues (grouped errors, crashes, and user feedback) and list them with status, occurrences, users impacted, assignee, and first and last seen. The query uses Sentry issue search syntax and runs as written; when Sentry rejects it or nothing matches, the result suggests a corrected query. For individual events, counts, or aggregates, use search_errors, search_logs, or search_traces.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    query: z
      .string()
      .trim()
      .default("is:unresolved")
      .describe(
        "Sentry issue search syntax, run as written, e.g. `is:unresolved level:error firstSeen:-24h assigned:me release:latest environment:production issue.priority:high issue.category:feedback userCount:>100`.",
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
      .describe(
        "No effect. Queries run as written, so there is nothing to explain.",
      ),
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

    // The query runs as written. When Sentry rejects it or it matches
    // nothing, the agent only suggests a fix, which the caller can choose to
    // run.
    const { sort, period } = params;
    const suggestFix = (problem: string) =>
      suggestSearchIssuesFix({
        query: params.query,
        sort,
        problem,
        organizationSlug: params.organizationSlug,
        apiService,
        projectId,
      });

    const rewritten = rewriteIssueQuery(params.query);
    const query = rewritten.query;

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
    const literalTextNote =
      issues.length === 0 && !emptySuggestion
        ? formatLiteralTextQueryNote(
            params.query,
            "is:unresolved level:error",
            "issues",
          )
        : null;

    return buildIssueResults({
      issues,
      organizationSlug: params.organizationSlug,
      inputQuery: params.query,
      query,
      sort,
      period,
      projectSlugOrId: params.projectSlugOrId ?? undefined,
      notes: [
        ...(emptySuggestion
          ? [
              `**Note:** Nothing matched the query as written. ${emptySuggestion}`,
            ]
          : []),
        ...(rewritten.notes.length > 0
          ? [`Query rewritten: ${rewritten.notes.join(" ")} Ran \`${query}\`.`]
          : []),
        ...(literalTextNote ? [literalTextNote] : []),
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
