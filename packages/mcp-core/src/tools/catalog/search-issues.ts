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
import {
  ISSUE_QUERY_DESCRIPTION,
  ISSUE_SEARCH_SYNTAX_POINTER,
} from "../support/search-events/search-syntax";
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

// Sentry's message when a typed built-in key, such as project.id, gets a value
// of the wrong type (src/sentry/api/event_search.py).
const TYPED_KEY_VALUE_ERROR_PATTERN =
  /(?:^|\s)([A-Za-z_][\w.]*): Invalid (number|boolean): /;

/**
 * Hint for a filter that Sentry read as a typed built-in key while the caller
 * likely meant a custom tag with the same name, such as a `project.id` tag
 * holding a string. Only `tags[key]` reaches the tag. Null when the error is
 * not that case.
 */
function formatBuiltInKeyTagHint(
  query: string,
  errorMessage: string,
): string | null {
  const match = TYPED_KEY_VALUE_ERROR_PATTERN.exec(errorMessage);
  if (!match) {
    return null;
  }
  const [, key, valueType] = match;
  const writesBareKey = query
    .split(/\s+/)
    .some((token) => token.replace(/^!/, "").startsWith(`${key}:`));
  if (!writesBareKey) {
    return null;
  }
  return `\`${key}\` is a built-in Sentry search key that takes a ${valueType}. If \`${key}\` is a custom tag on your events, filter it with \`tags[${key}]:<value>\` instead.`;
}

export default defineTool({
  name: "search_issues",
  title: "Search Issues",
  skills: ["inspect", "triage", "seer"], // Available in inspect, triage, and seer skills
  requiredScopes: ["event:read"],
  description: `Search Sentry issues (grouped errors, crashes, and user feedback) and list them with status, occurrences, users impacted, assignee, and first and last seen. ${ISSUE_SEARCH_SYNTAX_POINTER} For individual events, counts, or aggregates, use search_errors, search_logs, or search_traces.`,
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    query: z
      .string()
      .trim()
      .default("is:unresolved")
      .describe(ISSUE_QUERY_DESCRIPTION),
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

    // The query runs as written. When Sentry rejects it, the agent only
    // suggests a fix, which the caller can choose to run. An empty result
    // gets no agent call: a valid query that matches nothing usually has
    // nothing to fix.
    const { sort, period } = params;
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
        // Occurrences and users should match the query's event filters.
        filteredCounts: true,
      });
    } catch (error) {
      if (!(error instanceof ApiValidationError)) {
        throw error;
      }
      const tagHint = formatBuiltInKeyTagHint(query, error.toUserMessage());
      if (tagHint) {
        throw new UserInputError(`${error.toUserMessage()}\n\n${tagHint}`, {
          cause: error,
        });
      }
      const suggestion = await suggestSearchIssuesFix({
        query: params.query,
        sort,
        problem: `Sentry rejected it as written: ${error.toUserMessage()}`,
        organizationSlug: params.organizationSlug,
        apiService,
        projectId,
      });
      if (!suggestion) {
        throw error;
      }
      throw new UserInputError(`${error.toUserMessage()}\n\n${suggestion}`, {
        cause: error,
      });
    }
    getActiveSpan()?.setAttribute(
      "gen_ai.tool.call.result.count",
      issues.length,
    );
    const literalTextNote =
      issues.length === 0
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
