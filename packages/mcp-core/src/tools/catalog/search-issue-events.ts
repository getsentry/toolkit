import { getActiveSpan } from "@sentry/core";
import { z } from "zod";
import { ApiValidationError } from "../../api-client";
import { UserInputError } from "../../errors";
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
import { suggestSearchIssueEventsFix } from "../support/search-issue-events/agent";
import { RECOMMENDED_FIELDS } from "../support/search-issue-events/config";
import {
  buildIssueEventResults,
  searchIssueEventsOutputSchema,
} from "../support/search-issue-events/results";
import { timeRangeFromTimestampFilters } from "../support/search-events/utils";
import { parseIssueParams } from "../support/search-issue-events/utils";

export default defineTool({
  name: "search_issue_events",
  title: "Search Issue Events",
  skills: ["inspect", "triage"], // Available in inspect and triage skills
  requiredScopes: ["event:read"],
  description:
    "Search and filter the individual events (occurrences) of one Sentry issue, newest first, by environment, release, user, trace, or time. The query uses Sentry event search syntax and runs as written; when Sentry rejects it or nothing matches, the result suggests a corrected query. Use search_issues to search across issues.",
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
        "Sentry event search syntax, run as written, e.g. `environment:production release:1.0.0 user.email:alice@example.com trace:<id>`.",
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
      .describe(
        "The project slug. Helps suggest fixes that use project-specific tags.",
      ),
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
      .describe(
        "No effect. Queries run as written, so there is nothing to explain.",
      ),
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

    // Resolve the project ID, if given, so suggestions see its tags.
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

    // The query runs as written. When Sentry rejects it or it matches
    // nothing, the agent only suggests a fix, which the caller can choose to
    // run.
    const query = params.query ?? "";
    const fields = RECOMMENDED_FIELDS;
    // Empty string is allowed by the schema; treat it like missing.
    const sortParam = params.sort || "-timestamp";
    // `period`, else the bounds of absolute `timestamp:` filters, so the 14d
    // default doesn't cut them off.
    const timeParams: { statsPeriod?: string; start?: string; end?: string } =
      params.period !== undefined
        ? { statsPeriod: params.period }
        : (timeRangeFromTimestampFilters(params.query) ?? {
            statsPeriod: "14d",
          });
    const suggestFix = (problem: string) =>
      suggestSearchIssueEventsFix({
        query,
        problem,
        statsPeriod: params.period,
        organizationSlug,
        apiService,
        projectId,
      });

    let eventsResponse: Awaited<
      ReturnType<typeof apiService.listEventsForIssue>
    >;
    try {
      eventsResponse = await apiService.listEventsForIssue({
        organizationSlug,
        issueId,
        query,
        limit: params.limit,
        ...timeParams,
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
      queryNotes: emptySuggestion
        ? [`**Note:** Nothing matched the query as written. ${emptySuggestion}`]
        : [],
      experimentalMode: context.experimentalMode ?? false,
      availableToolNames: context.availableToolNames,
      directToolNames: context.directToolNames,
    });
  },
});
