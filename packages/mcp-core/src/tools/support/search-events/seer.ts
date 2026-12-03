import { logger, metrics } from "@sentry/core";
import { isAggregateFieldOrEquation } from "@sentry/toolkit-core/events-fields";
import { getSortField } from "@sentry/toolkit-core/events-sort";
import { ZodError, type z } from "zod";
import type { CrossEventQueries, SentryApiService } from "../../../api-client";
import {
  ApiAuthenticationError,
  ApiError,
  type SearchAgentQuerySchema,
} from "../../../api-client/index";
import { sleep } from "../../../internal/fetch-utils";
import { omitUndefined } from "../../../internal/type-guards";
import { logWarn } from "../../../telem/logging";
import { UserInputError } from "../../../errors";
import {
  type EventsApiDataset,
  normalizeEventsDataset,
  type PublicEventsDataset,
} from "../../../utils/events-datasets";
import type { ExploreMode } from "../../../utils/url-utils";
import {
  TimeSeriesConfigSchema,
  type TimeSeriesConfig,
} from "../../../utils/time-series";
import { RECOMMENDED_FIELDS } from "./config";

export const SEER_SEARCH_AGENT_POLLING_INTERVAL = 1000; // 1 second
export const SEER_SEARCH_AGENT_TIMEOUT = 60 * 1000; // 1 minute

// Sentry's sentinel for all projects the user can access.
const ALL_ACCESSIBLE_PROJECTS = -1;

// Gradual rollout flag for Seer translation in the search tools. The search agent
// endpoints themselves are ungated; `hideAiFeatures` is checked separately.
const SEER_TRANSLATE_FEATURE = "mcp-search-events-seer-translate";
// Sentry requires this flag for the search agent's `Issues` strategy.
const SEER_ISSUES_SEARCH_FEATURE = "gen-ai-issues-search";

const SEER_EXPLANATION = "Translated by Seer's search agent.";

const SEER_STRATEGIES = {
  errors: "Errors",
  logs: "Logs",
  spans: "Traces",
  metrics: "Metrics",
} as const satisfies Partial<Record<PublicEventsDataset, string>>;

export type SeerSearchDataset = keyof typeof SEER_STRATEGIES;

export function isSeerSearchDataset(
  dataset: string | undefined,
): dataset is SeerSearchDataset {
  return dataset !== undefined && dataset in SEER_STRATEGIES;
}

export interface SeerSearchTranslation {
  query: string;
  fields: string[];
  sort: string;
  timeParams: { statsPeriod?: string; start?: string; end?: string };
  timeSeries: TimeSeriesConfig | null;
  crossEventQueries: CrossEventQueries;
  // Other projects Seer suggested searching beyond the requested one.
  suggestedProjectIds: number[];
  explanation: string;
  // Correctness warnings must be shown even when explanations are disabled.
  warning?: string | undefined;
  // Identifies the run in the assisted query outcome metric.
  runId: string;
  mode: ExploreMode;
  organizationFeatures: string[];
}

function extractErrorReason(err: Error): string {
  if (err instanceof ApiError && err.detail) {
    return err.detail;
  }
  return err.message;
}

// Seer doesn't return results, so the caller reports whether the translated
// query found anything. Mirrors `trackAiQueryOutcome` in Sentry's frontend
// (`static/app/components/searchQueryBuilder/askSeerCombobox/utils.ts`), which
// reports the same metric with an `assisted_query.search_bar.*` referrer.
export function trackAiQueryOutcome({
  dataset,
  mode,
  organization,
  resultCount,
  runId,
  error = false,
}: {
  dataset: EventsApiDataset;
  mode: ExploreMode;
  organization: { slug: string; features: string[] };
  resultCount: number;
  runId: string;
  error?: string | boolean | Error;
}): void {
  const outcome = error
    ? "error_on_load"
    : resultCount > 0
      ? "has_results"
      : "empty_results";
  const errorReason =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? extractErrorReason(error)
        : undefined;

  const referrer = `assisted_query.mcp.${dataset === "spans" ? "traces" : dataset}`;
  // Seer runs are stored as conversations in the `sentry` org.
  const conversationUrl = `https://sentry.io/organizations/sentry/explore/agents/conversations/${encodeURIComponent(runId)}/`;
  const codeMode = organization.features.includes(
    "seer-assisted-query-codemode",
  );
  const crossEventEnabled = organization.features.includes(
    "seer-assisted-query-cross-event-explorer",
  );

  const attributes = {
    dataset,
    mode,
    org_slug: organization.slug,
    referrer,
    run_id: runId,
    conversation_url: conversationUrl,
    outcome,
    error_reason: errorReason,
    code_mode: codeMode,
    cross_event_enabled: crossEventEnabled,
  };

  logger.info("assisted_query.outcome", {
    ...attributes,
    result_count: resultCount,
  });
  metrics.distribution("assisted_query.outcome", resultCount, { attributes });
}

// Returns the org's features when Seer translation is enabled, otherwise null.
async function getSeerSearchAgentFeatures(
  apiService: SentryApiService,
  organizationSlug: string,
): Promise<string[] | null> {
  // Sentry omits `features` unless explicitly requested.
  const organization = await apiService.getOrganization(organizationSlug, {
    includeFeatureFlags: true,
    detailed: false,
  });
  if (organization.hideAiFeatures) {
    return null;
  }
  const features = organization.features ?? [];
  return features.includes(SEER_TRANSLATE_FEATURE) ? features : null;
}

function toSearchTranslation(
  result: z.output<typeof SearchAgentQuerySchema>,
  dataset: SeerSearchDataset,
  suggestedProjectIds: number[],
  run: { runId: string; organizationFeatures: string[] },
  timeSeriesOverride?: TimeSeriesConfig,
): SeerSearchTranslation {
  const aggregates = result.visualization.flatMap((chart) => chart.y_axes);
  const fields =
    result.mode === "aggregates"
      ? [...new Set([...result.group_by, ...aggregates])]
      : [];
  if (fields.length === 0) {
    fields.push(...RECOMMENDED_FIELDS[normalizeEventsDataset(dataset)].basic);
  }

  const defaultSort =
    result.mode === "aggregates" && aggregates[0]
      ? `-${aggregates[0]}`
      : "-timestamp";
  let sort = result.sort.trim() || defaultSort;
  // The handler adds the sort field to the selected fields, except for a
  // non-aggregate sort in an aggregate query since that would change the
  // grouping. Fall back to the default sort instead of letting Sentry reject it.
  const sortField = getSortField(sort);
  if (
    result.mode === "aggregates" &&
    !isAggregateFieldOrEquation(sortField) &&
    !fields.includes(sortField)
  ) {
    sort = defaultSort;
  }

  // Seer always returns a chart for aggregates since Explore shows one, but only
  // sets an interval when the user asks for time buckets, e.g. "per day". The
  // time series endpoint can't group, so grouped queries stay a table.
  const chartWithInterval = result.visualization.find(
    (chart) => chart.interval && chart.y_axes[0],
  );
  const hasTransformations = timeSeriesOverride
    ? timeSeriesOverride.axes.some(
        (axis) => (axis.transformations?.length ?? 0) > 0,
      )
    : result.visualization.some(
        (chart) => (chart.transformations?.length ?? 0) > 0,
      );
  if (
    (timeSeriesOverride || hasTransformations) &&
    result.group_by.length > 0
  ) {
    throw new UserInputError(
      "Grouped transformed time series are not supported. Remove grouping and retry with timeSeries.axes.",
    );
  }
  if (
    !timeSeriesOverride &&
    hasTransformations &&
    (result.mode !== "aggregates" ||
      !chartWithInterval ||
      result.visualization.some(
        (chart) => (chart.transformations?.length ?? 0) > 0 && !chart.interval,
      ))
  ) {
    throw new UserInputError(
      "The translated transformations need a supported time-series request. Supply explicit timeSeries.axes and interval instead.",
    );
  }
  if (
    dataset !== "errors" &&
    !timeSeriesOverride &&
    chartWithInterval &&
    result.visualization.some(
      (chart) =>
        chart.y_axes.length > 0 &&
        chart.interval &&
        chart.interval !== chartWithInterval.interval,
    )
  ) {
    throw new UserInputError(
      "Time-series charts with different intervals cannot be combined. Retry with one explicit timeSeries.interval.",
    );
  }
  const timeSeries =
    timeSeriesOverride ??
    (result.mode === "aggregates" &&
    result.group_by.length === 0 &&
    chartWithInterval?.interval &&
    chartWithInterval.y_axes[0]
      ? TimeSeriesConfigSchema.parse({
          axes: (dataset === "errors" && !hasTransformations
            ? [chartWithInterval]
            : result.visualization.filter(
                (chart) => chart.interval === chartWithInterval.interval,
              )
          ).flatMap((chart) =>
            chart.y_axes.map((yAxis) => ({
              yAxis,
              transformations: chart.transformations,
            })),
          ),
          interval: chartWithInterval.interval,
        })
      : null);

  let timeParams: SeerSearchTranslation["timeParams"];
  if (result.stats_period) {
    timeParams = { statsPeriod: result.stats_period };
  } else if (result.start && result.end) {
    timeParams = { start: result.start, end: result.end };
  } else {
    timeParams = { statsPeriod: "14d" };
  }

  // Filters on other events in the same trace, only returned for spans.
  const crossEventQueries: CrossEventQueries = omitUndefined({
    spanQuery: result.span_query || undefined,
    logQuery: result.log_query || undefined,
    metricQuery: result.metric_query || undefined,
  });
  const crossEventFilters = [
    ["spans", crossEventQueries.spanQuery],
    ["logs", crossEventQueries.logQuery],
    ["metrics", crossEventQueries.metricQuery],
  ]
    .filter(([, query]) => query)
    .map(([type, query]) => `${type} \`${query}\``);

  let explanation = SEER_EXPLANATION;
  let warning: string | undefined;
  if (crossEventFilters.length > 0) {
    if (timeSeriesOverride || hasTransformations) {
      throw new UserInputError(
        "Transformed time series do not support cross-event filters. Remove filters on other events in the trace and retry.",
      );
    }
    if (timeSeries) {
      // The time series endpoint doesn't support cross-event filters.
      warning = `**Warning:** Time series results are unfiltered by the requested cross-event filters (${crossEventFilters.join(", ")}). Counts and other values may include events outside the requested subset.`;
    } else {
      explanation += ` Only includes results whose trace also has matching ${crossEventFilters.join(", ")}.`;
    }
  }

  return {
    query: result.query,
    fields,
    sort,
    timeParams,
    timeSeries,
    crossEventQueries,
    suggestedProjectIds,
    explanation,
    warning,
    runId: run.runId,
    mode: result.mode === "aggregates" ? "aggregate" : "samples",
    organizationFeatures: run.organizationFeatures,
  };
}

type SearchAgentStrategy =
  | (typeof SEER_STRATEGIES)[SeerSearchDataset]
  | "Issues";

interface SearchAgentRun {
  result: z.output<typeof SearchAgentQuerySchema>;
  projectIds: number[];
  runId: string;
  organizationFeatures: string[];
}

/**
 * Starts a search agent run and polls it until it finishes.
 *
 * Returns null when Seer is unavailable for the organization, cannot translate
 * the query, or does not finish in time.
 */
async function runSearchAgent({
  apiService,
  organizationSlug,
  projectId,
  strategy,
  query,
  requiredFeature,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  projectId?: string | undefined;
  strategy: SearchAgentStrategy;
  query: string;
  // A strategy-specific flag that Sentry also checks before starting the run.
  requiredFeature?: string;
}): Promise<SearchAgentRun | null> {
  try {
    const organizationFeatures = await getSeerSearchAgentFeatures(
      apiService,
      organizationSlug,
    );
    if (
      !organizationFeatures ||
      (requiredFeature && !organizationFeatures.includes(requiredFeature))
    ) {
      return null;
    }

    const run = await apiService.startSearchAgent({
      organizationSlug,
      projectIds: [projectId ? Number(projectId) : ALL_ACCESSIBLE_PROJECTS],
      naturalLanguageQuery: query,
      strategy,
    });

    const deadline = Date.now() + SEER_SEARCH_AGENT_TIMEOUT;
    while (Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
      const { session } = await apiService.getSearchAgentState({
        organizationSlug,
        runId: run.sentry_run_id,
      });

      if (session?.status === "completed") {
        const result = session.final_response?.responses[0];
        if (!result) {
          return null;
        }
        return {
          result,
          projectIds: session.final_response?.project_ids ?? [],
          runId: run.sentry_run_id,
          organizationFeatures,
        };
      }
      if (session?.status === "error") {
        return null;
      }

      // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
      await sleep(SEER_SEARCH_AGENT_POLLING_INTERVAL, apiService.signal);
    }

    logWarn("Seer search agent timed out", {
      extra: { organizationSlug, runId: run.sentry_run_id },
    });
    return null;
  } catch (error) {
    // A cancelled call must not fall back to the embedded agent.
    apiService.signal?.throwIfAborted();
    // An invalid token or an invalid translation should surface to the user
    // rather than fall back.
    if (
      error instanceof ApiAuthenticationError ||
      error instanceof UserInputError ||
      (strategy !== "Issues" && error instanceof ZodError)
    ) {
      throw error;
    }
    logWarn(error, { extra: { organizationSlug } });
    return null;
  }
}

/**
 * Translates a natural language query with Seer's search agent.
 *
 * Returns null when Seer is unavailable for the organization, cannot translate
 * the query, or does not finish in time, so the caller can fall back to the
 * embedded agent or direct query syntax.
 */
export async function translateWithSeer({
  apiService,
  organizationSlug,
  projectId,
  dataset,
  query,
  timeSeriesOverride,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  projectId?: string | undefined;
  dataset: SeerSearchDataset;
  query: string;
  timeSeriesOverride?: TimeSeriesConfig | undefined;
}): Promise<SeerSearchTranslation | null> {
  try {
    const run = await runSearchAgent({
      apiService,
      organizationSlug,
      projectId,
      strategy: SEER_STRATEGIES[dataset],
      query,
    });
    if (!run) {
      return null;
    }
    // Seer can suggest broadening a project-scoped search, e.g. to other
    // services in the same trace. With all projects requested there is nothing
    // to add.
    const suggestedProjectIds = projectId
      ? run.projectIds.filter((id) => id !== Number(projectId))
      : [];
    return toSearchTranslation(
      run.result,
      dataset,
      suggestedProjectIds,
      run,
      timeSeriesOverride,
    );
  } catch (error) {
    // A cancelled call must not fall back to the embedded agent.
    apiService.signal?.throwIfAborted();
    if (
      !timeSeriesOverride &&
      error instanceof ZodError &&
      error.issues.some((issue) =>
        issue.path.some((part) =>
          ["axes", "interval", "transformations"].includes(String(part)),
        ),
      )
    ) {
      throw new UserInputError(
        "Seer returned an unsupported time-series configuration. Retry with explicit timeSeries.axes, supported transformations, and a valid interval.",
        { cause: error },
      );
    }
    if (
      error instanceof ApiAuthenticationError ||
      error instanceof UserInputError
    ) {
      throw error;
    }
    logWarn(error, { extra: { organizationSlug } });
    return null;
  }
}

export interface SeerIssueSearchTranslation {
  query: string;
  // Empty when Seer returned no sort.
  sort: string;
  // Empty unless the user asked for a time period.
  statsPeriod: string;
  explanation: string;
}

/**
 * Translates a natural language issue search with Seer's `Issues` strategy.
 *
 * Sentry gates that strategy on `gen-ai-issues-search` on top of the shared
 * Seer translation checks. Returns null when any of them fail, so the caller
 * can fall back to the embedded agent or direct query syntax.
 */
export async function translateIssuesWithSeer({
  apiService,
  organizationSlug,
  projectId,
  query,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  projectId?: string | undefined;
  query: string;
}): Promise<SeerIssueSearchTranslation | null> {
  const run = await runSearchAgent({
    apiService,
    organizationSlug,
    projectId,
    strategy: "Issues",
    query,
    requiredFeature: SEER_ISSUES_SEARCH_FEATURE,
  });
  // search_issues only takes a relative period, so an absolute range would be
  // dropped silently. Fall back instead of searching the wrong window.
  if (!run || run.result.start || run.result.end) {
    return null;
  }
  return {
    query: run.result.query,
    sort: run.result.sort.trim(),
    statsPeriod: run.result.stats_period,
    explanation: SEER_EXPLANATION,
  };
}
