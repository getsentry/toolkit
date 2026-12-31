import { getColumnsAndAggregates } from "@sentry/toolkit-core/events-fields";
import { getActiveSpan } from "@sentry/core";
import {
  ensureSortInFields,
  resolveEventsSort,
} from "@sentry/toolkit-core/events-sort";
import {
  ONE_DAY_SECONDS,
  statsPeriodToSeconds,
} from "@sentry/toolkit-core/stats-period";
import { z } from "zod";
import {
  ApiValidationError,
  type CrossEventQueries,
  type Project,
} from "../../../api-client";
import { setTargetTagsAndAttributes } from "../../../telem/scope";
import { UserInputError } from "../../../errors";
import { hasAgentProvider } from "../../../internal/agents/provider-factory";
import { apiServiceFromContext } from "../../../internal/tool-helpers/api";
import {
  buildNotStoredSideQuests,
  buildSearchSideQuests,
  hasSearchSideQuests,
  hasSentData,
  type SearchSideQuests,
  type SideQuestDataset,
} from "../../../internal/search-side-quests";
import {
  ParamOrganizationSlug,
  ParamPeriod,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../../schema";
import { logWarn } from "../../../telem/logging";
import { scrubSensitiveText } from "../../../telem/sentry";
import type { Scope } from "../../../permissions";
import type { Access } from "../../../access";
import type { ServerContext } from "../../../types";
import type { StructuredToolOutput } from "../../types";
import { formatInterval } from "../chart/series";
import {
  isMetricsDataset,
  normalizeEventsDataset,
  PUBLIC_EVENTS_DATASETS,
  type PublicEventsDataset,
} from "../../../utils/events-datasets";
import {
  extractConversationIdFromSearchQuery,
  getTransformedMetricIdentity,
  isPublicSentryHost,
} from "../../../utils/url-utils";
import {
  buildTimeSeriesParam,
  buildTransformedTimeSeriesParam,
  type TimeSeriesQuery,
} from "../../../utils/time-series";
import { fetchEnvironmentNames, suggestSearchEventsFix } from "./agent";
import {
  RECOMMENDED_FIELDS,
  TRACE_METRICS_SAMPLE_IDENTITY_FIELDS,
} from "./config";
import { buildDroppedEventsNote } from "./dropped-events-note";
import { tryGetRecentUsage, tryListProjects } from "./side-quest-requests";
import { EVENT_QUERY_DESCRIPTION } from "./search-syntax";
import { getFieldRecoveryHints } from "./field-hints";
import { getUnknownAttributeHints } from "./unknown-attributes";
import {
  formatErrorResults,
  formatLogResults,
  formatProfileResults,
  formatSpanResults,
  formatTraceMetricsResults,
} from "./formatters";
import {
  buildStructuredReplayResults,
  DEFAULT_REPLAY_SORT,
  DEFAULT_REPLAY_STATS_PERIOD,
  formatReplayResults,
  isValidReplaySort,
  type SearchReplaysStructuredContent,
} from "./replays";
import {
  buildStructuredEventsResult,
  buildStructuredTimeSeriesResult,
  type DatasetSearchStructuredContent,
  type StructuredSearchDataset,
} from "./structured";
import {
  formatEventsValidationResults,
  formatLiteralTextQueryNote,
  isAggregateQuery,
  normalizeNumericIssueFilters,
  readRegexFilterValue,
  recordEventsSearchValidationTelemetry,
  timeRangeFromTimestampFilters,
  validateEventsSearch,
} from "./utils";

export const SEARCH_EVENTS_DATASETS = [
  ...PUBLIC_EVENTS_DATASETS,
  "replays",
] as const;
const DEFAULT_EVENTS_SORT = "-timestamp";
const EMPTY_RESULT_PROBLEM =
  "It ran as written and matched nothing. If a filter key or value looks wrong for this dataset, such as a misspelled or nonexistent attribute, or words that should be a key:value filter, suggest a corrected request. Otherwise return the request unchanged.";

function defaultSortForDataset(dataset: PublicEventsDataset | "replays") {
  return dataset === "replays" ? DEFAULT_REPLAY_SORT : DEFAULT_EVENTS_SORT;
}

/**
 * Default sort when the caller gives none: the first aggregate or
 * equation, descending, when the fields aggregate. Sorting an aggregate
 * request by `timestamp` would add it as a group-by column.
 */
function defaultSortForFields(
  dataset: PublicEventsDataset | "replays",
  fields: readonly string[],
): string {
  return resolveEventsSort({ fields }).sort ?? defaultSortForDataset(dataset);
}

function literalTextQuerySyntaxExample(
  dataset: PublicEventsDataset | "replays",
): string {
  if (dataset === "errors") return "level:error";
  if (dataset === "logs") return "severity:error";
  return "environment:production";
}

function defaultFieldsForDataset(dataset: PublicEventsDataset): string[] {
  return RECOMMENDED_FIELDS[normalizeEventsDataset(dataset)].basic;
}

function buildRequestFields(
  dataset: PublicEventsDataset | "replays",
  fields: string[],
): string[] {
  if (dataset === "replays" || isAggregateQuery(fields)) {
    return fields;
  }
  if (dataset === "logs") {
    return [...new Set([...fields, "id"])];
  }
  return isMetricsDataset(dataset)
    ? [...new Set([...fields, ...TRACE_METRICS_SAMPLE_IDENTITY_FIELDS])]
    : fields;
}

function isTraceItemDataset(dataset: PublicEventsDataset | "replays"): boolean {
  return dataset === "spans" || dataset === "logs" || dataset === "metrics";
}

function hasFields(fields?: string[] | null): fields is string[] {
  return Array.isArray(fields) && fields.length > 0;
}

function appendHints(message: string, hints: readonly string[]): string {
  return hints.length > 0 ? `${message}\n\n${hints.join("\n")}` : message;
}

function formatSearchValue(value: string): string {
  return /^[^\s"',[\]]+$/.test(value) ? value : JSON.stringify(value);
}

export function formatEnvironmentFilter(
  environment?: string | string[] | null,
): string | undefined {
  if (!environment) {
    return undefined;
  }

  const environments = Array.isArray(environment) ? environment : [environment];
  const [first, ...rest] = environments;
  if (first === undefined) {
    return undefined;
  }
  if (rest.length === 0) {
    return `environment:${formatSearchValue(first)}`;
  }
  return `environment:[${environments.map(formatSearchValue).join(",")}]`;
}

function appendSearchFilter(query: string, filter?: string): string {
  const trimmedQuery = query.trim();
  if (!filter) {
    return trimmedQuery;
  }
  if (tokenizeSearchQuery(trimmedQuery).includes(filter)) {
    return trimmedQuery;
  }
  return [trimmedQuery, filter].filter(Boolean).join(" ");
}

/**
 * Collect the environment names a search actually filters on — from both the
 * separate `environment` field and any `environment:` token in the query string.
 * Sentry only validates the former against real environments, so a bad value in
 * the query (e.g. a typo) otherwise slips through and silently returns nothing.
 */
export function collectRequestedEnvironments(
  environment: string | string[] | null | undefined,
  query: string,
): string[] {
  const values: string[] = [];
  if (typeof environment === "string") {
    values.push(environment);
  } else if (Array.isArray(environment)) {
    values.push(...environment);
  }
  // Tokenize (quote/escape-aware) and only take tokens that ARE an `environment:`
  // filter, so dotted keys like `deployment.environment:` and `environment:`
  // inside quoted text (e.g. a message value) aren't mistaken for a filter.
  const tokens = tokenizeSearchQuery(query);
  for (let i = 0; i < tokens.length; i++) {
    const match = /^environment:(.*)$/is.exec(tokens[i] ?? "");
    if (!match) {
      continue;
    }
    let value = match[1] ?? "";
    // An IN-list (`environment:[a, b]`) can be split across tokens on its
    // internal spaces; rejoin following tokens until the list is closed.
    while (
      value.startsWith("[") &&
      !value.includes("]") &&
      i + 1 < tokens.length
    ) {
      value += ` ${tokens[++i]}`;
    }
    const inner =
      value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
    for (const part of inner.split(",")) {
      const cleaned = part.trim().replace(/^["']|["']$/g, "");
      if (cleaned) {
        values.push(cleaned);
      }
    }
  }
  return values;
}

/**
 * Note listing the org's real environments when a search references one that
 * doesn't exist, so the caller can retry with a valid name. We don't guess a
 * match — the calling agent maps from the list.
 */
export function formatUnknownEnvironmentNote(
  unknown: string[],
  available: string[],
): string {
  const uniqueUnknown = [...new Set(unknown)].map((name) => `\`${name}\``);
  const shown = available.slice(0, 50).map((name) => `\`${name}\``);
  const more =
    available.length > shown.length ? ` (${available.length} total)` : "";
  const label = uniqueUnknown.length === 1 ? "environment" : "environments";
  return `> ⚠️ Requested ${label} not found in this organization: ${uniqueUnknown.join(", ")}. Available environments: ${shown.join(", ")}${more}. Re-run filtering by one of these, or omit the environment to search all.`;
}

function applyEnvironmentToEventsQuery(
  dataset: PublicEventsDataset | "replays",
  query: string,
  environment?: string | string[] | null,
): string {
  if (dataset === "replays") {
    return query;
  }
  return appendSearchFilter(query, formatEnvironmentFilter(environment));
}

function tokenizeSearchQuery(query: string): string[] {
  const tokens: string[] = [];
  let currentToken = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < query.length; i += 1) {
    const char = query.charAt(i);
    if (escaped) {
      currentToken += char;
      escaped = false;
      continue;
    }

    if (char === "\\") {
      currentToken += char;
      escaped = true;
      continue;
    }

    if (quote) {
      currentToken += char;
      if (char === quote) {
        quote = null;
      }
      continue;
    }

    const regexValue = readRegexFilterValue(query, i);
    if (regexValue) {
      currentToken += regexValue;
      i += regexValue.length - 1;
      continue;
    }

    if (char === '"' || char === "'") {
      currentToken += char;
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (currentToken) {
        tokens.push(currentToken);
        currentToken = "";
      }
      continue;
    }

    currentToken += char;
  }

  if (currentToken) {
    tokens.push(currentToken);
  }

  return tokens;
}

export type SearchEventsDataset = (typeof SEARCH_EVENTS_DATASETS)[number];

export interface SearchEventsParams {
  organizationSlug: string;
  dataset: SearchEventsDataset;
  query?: string | undefined;
  fields?: string[] | null | undefined;
  sort?: string | null | undefined;
  projectSlug: string | null;
  environment?: string | string[] | undefined;
  period?: string | undefined;
  regionUrl: string | null;
  limit: number;
  timeSeries?: TimeSeriesQuery | undefined;
  crossEventQueries?: CrossEventQueries | undefined;
}

export interface MarkdownSearchEventsOptions {
  output?: "markdown";
}

/**
 * Returns the payload a dataset tool declares as its `outputSchema` instead
 * of markdown. That schema is per dataset, so the caller sets the dataset.
 */
export interface StructuredSearchEventsOptions {
  output: "structured";
}

export type RunSearchEventsOptions =
  | MarkdownSearchEventsOptions
  | StructuredSearchEventsOptions;

const searchLimitParam = z
  .number()
  .min(1)
  .max(100)
  .default(10)
  .describe("Maximum number of results to return.");

const environmentParam = (description: string) =>
  z
    .union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1)])
    // Keep optional (omit when unused). Do not add .nullable(): Zod emits nested
    // anyOf for union+null, which some model APIs reject on tool schemas.
    .optional()
    .describe(description);

/**
 * Input schema for the legacy multi-dataset search_events tool.
 */
export function buildSearchEventsInputSchema() {
  return {
    organizationSlug: ParamOrganizationSlug,
    dataset: z
      .enum(SEARCH_EVENTS_DATASETS)
      .describe("Dataset to search. The search never switches datasets."),
    query: z.string().trim().optional().describe(EVENT_QUERY_DESCRIPTION),
    fields: z
      .array(z.string())
      .nullable()
      .optional()
      .describe(
        "Columns to return; omit for defaults. Include aggregates such as count() or avg() for statistics. Leave null for replays.",
      ),
    sort: z
      .string()
      .trim()
      .nullable()
      .optional()
      .describe(
        "Sort field, - prefix for descending, such as -count() for aggregates. Replays use replay sorts such as -started_at or -count_errors.",
      ),
    projectSlug: ParamProjectSlug.nullable().default(null),
    environment: environmentParam(
      "Environment name or list of names; replays only. For other datasets, filter environment in the query.",
    ),
    period: ParamPeriod.optional(),
    regionUrl: ParamRegionUrl.nullable().default(null),
    limit: searchLimitParam,
  };
}

/**
 * Input schema for dataset-specific event tools (search_errors, search_logs,
 * search_traces, search_metrics, search_profiles). The dataset comes from the
 * tool, so there is no `dataset` parameter. Environment goes in the query.
 */
export function buildDatasetSearchInputSchema() {
  return {
    organizationSlug: ParamOrganizationSlug,
    query: z.string().trim().optional().describe(EVENT_QUERY_DESCRIPTION),
    fields: z
      .array(z.string())
      .nullable()
      .optional()
      .describe(
        "Columns to return; omit unless you need exact columns. Include aggregates such as count() or avg() for statistics.",
      ),
    sort: z
      .string()
      .trim()
      .nullable()
      .optional()
      .describe(
        "Sort field, - prefix for descending, such as -count() for aggregates. Omit unless you need a specific order.",
      ),
    projectSlug: ParamProjectSlug.nullable().default(null),
    period: ParamPeriod.optional(),
    regionUrl: ParamRegionUrl.nullable().default(null),
    limit: searchLimitParam,
  };
}

function validateTimeSeriesSearchInput(
  params: Readonly<Record<string, unknown>>,
) {
  return Object.hasOwn(params, "interval")
    ? "Set the bucket size with timeSeries.interval. Remove the top-level interval."
    : undefined;
}

export function buildTraceItemSearchInput(yAxisDescription?: string) {
  return {
    inputSchema: {
      ...buildDatasetSearchInputSchema(),
      timeSeries: buildTransformedTimeSeriesParam(yAxisDescription),
    },
    validateRawInput: validateTimeSeriesSearchInput,
  };
}

/** Input for search_errors, where the dataset does not support transformations. */
export function buildErrorSearchInput() {
  return {
    inputSchema: {
      ...buildDatasetSearchInputSchema(),
      timeSeries: buildTimeSeriesParam(
        "Aggregate such as count() or count_unique(user).",
      ),
    },
    validateRawInput: validateTimeSeriesSearchInput,
  };
}

const crossEventQueryParam = (dataset: string) =>
  z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(`${dataset} search syntax, run as written.`);

/** Trace filters on other events, for search_traces. */
export const crossEventQueriesParam = z
  .strictObject({
    spanQuery: crossEventQueryParam("Span"),
    logQuery: crossEventQueryParam("Log"),
    metricQuery: crossEventQueryParam("Metric"),
  })
  .optional()
  .describe(
    "Only return spans whose trace also has a matching span, log, or metric, such as logQuery `severity:error`. Applies to rows and timeSeries.",
  );

/**
 * Input schema for search_replays. Replays return lists only, so there are no
 * fields, and environment is a separate parameter.
 */
export function buildReplaySearchInputSchema() {
  return {
    organizationSlug: ParamOrganizationSlug,
    query: z
      .string()
      .trim()
      .optional()
      .describe(
        "Replay search syntax, run as written, such as count_errors:>0 or url:*checkout*. An empty search returns a suggested query.",
      ),
    sort: z
      .string()
      .trim()
      .nullable()
      .optional()
      .describe(
        "Replay sort, - prefix for descending: -started_at (default), -count_errors, -count_rage_clicks, or -duration.",
      ),
    projectSlug: ParamProjectSlug.nullable().default(null),
    environment: environmentParam("Environment name or list of names."),
    period: ParamPeriod.optional(),
    regionUrl: ParamRegionUrl.nullable().default(null),
    limit: searchLimitParam,
  };
}

export const SEARCH_EVENTS_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: true,
};

/**
 * Shared config for search_events and the dataset-specific search tools.
 */
export function searchToolBase(toolName: string): {
  access: Access[];
  requiredScopes: Scope[];
  annotations: typeof SEARCH_EVENTS_ANNOTATIONS;
  onError(
    error: unknown,
    params: Record<string, unknown>,
    context: ServerContext,
  ): void;
} {
  return {
    access: ["inspect", "triage", "seer"],
    requiredScopes: ["event:read"],
    annotations: SEARCH_EVENTS_ANNOTATIONS,
    onError(error, params, context) {
      logSearchEventsError(toolName, error, params, context);
    },
  };
}

// Log the failing query and how it failed so we can see which real queries
// fail (the failure surfaces as a UserInputError that isn't reported to
// Sentry). Scrubbed here so tokens/emails don't reach any log sink.
export function logSearchEventsError(
  toolName: string,
  error: unknown,
  params: Record<string, unknown>,
  context: ServerContext,
): void {
  const query = params["query"];
  logWarn(`${toolName} query failed`, {
    loggerScope: ["tools", toolName],
    extra: {
      errorName: error instanceof Error ? error.name : typeof error,
      // The message distinguishes causes that share a name (e.g.
      // UserInputError: no-output vs validation vs provider outage).
      errorMessage: scrubSensitiveText(
        error instanceof Error ? error.message : String(error),
      ),
      organizationSlug:
        (typeof params["organizationSlug"] === "string"
          ? params["organizationSlug"]
          : null) ?? context.constraints.organizationSlug,
      query: typeof query === "string" ? scrubSensitiveText(query) : null,
    },
  });
}

export function runSearchEvents(
  params: SearchEventsParams,
  context: ServerContext,
  options?: MarkdownSearchEventsOptions,
): Promise<string>;
export function runSearchEvents(
  params: SearchEventsParams & { dataset: "replays" },
  context: ServerContext,
  options: StructuredSearchEventsOptions,
): Promise<StructuredToolOutput<SearchReplaysStructuredContent>>;
/**
 * Unchecked narrowing: the builders return the shared payload with loose
 * row links, and this overload asserts the links match `TDataset`'s output
 * schema. That holds because structured runs keep the caller's dataset and each row's
 * links come from that dataset's `defineDatasetConfig`.
 */
export function runSearchEvents<TDataset extends StructuredSearchDataset>(
  params: SearchEventsParams & { dataset: TDataset },
  context: ServerContext,
  options: StructuredSearchEventsOptions,
): Promise<StructuredToolOutput<DatasetSearchStructuredContent<TDataset>>>;
/**
 * Shared handler for search_events and the dataset-specific search tools.
 */
export async function runSearchEvents(
  params: SearchEventsParams,
  context: ServerContext,
  options: RunSearchEventsOptions = {},
): Promise<string | StructuredToolOutput> {
  const structured = options.output === "structured";
  const apiService = apiServiceFromContext(context, {
    regionUrl: params.regionUrl ?? undefined,
  });
  const organizationSlug = params.organizationSlug;
  const toolSession = {
    experimentalMode: context.experimentalMode ?? false,
    availableToolNames: context.availableToolNames,
    directToolNames: context.directToolNames,
    tipHistory: context.tipHistory,
  };

  setTargetTagsAndAttributes(params);

  const inputDataset = params.dataset;
  const explicitTimeSeries = params.timeSeries;
  if (
    explicitTimeSeries &&
    (!structured ||
      !(isTraceItemDataset(inputDataset) || inputDataset === "errors"))
  ) {
    throw new UserInputError(
      "Use search_errors, search_traces, search_logs, or search_metrics for time series.",
    );
  }
  if (explicitTimeSeries && (hasFields(params.fields) || params.sort?.trim())) {
    throw new UserInputError(
      "Omit fields and sort when using timeSeries. Put the aggregates in timeSeries.axes.",
    );
  }
  if (explicitTimeSeries && inputDataset === "metrics") {
    for (const { yAxis } of explicitTimeSeries.axes) {
      getTransformedMetricIdentity(yAxis);
    }
  }

  // Other tools take lowercase `all` for every project, so agents pass it
  // here too. It means the same thing as no project.
  const projectSlug = params.projectSlug === "all" ? null : params.projectSlug;
  // Without a project, Sentry only searches projects whose teams the user
  // belongs to, and rejects the search when there are none. `-1` searches
  // every project the user can access, as the UI's "All Projects" does.
  const project = projectSlug
    ? await apiService.getProject({
        organizationSlug,
        projectSlugOrId: projectSlug,
      })
    : null;
  const projectId = project ? String(project.id) : "-1";

  const getNotStoredSideQuests = async (
    searchedProject: Project,
    sideQuestDataset: SideQuestDataset,
  ): Promise<SearchSideQuests> => {
    const { statsPeriod } = timeParams;
    // A time series already gets the dropped events note, and an absolute range
    // can end before the last 24 hours.
    const usage =
      explicitTimeSeries || !statsPeriod
        ? undefined
        : await tryGetRecentUsage(context, {
            organizationSlug,
            regionUrl: params.regionUrl,
            projectId,
            dataset: sideQuestDataset,
          });
    const sideQuests =
      usage &&
      (await buildNotStoredSideQuests(
        {
          dataset: sideQuestDataset,
          organizationSlug,
          project: searchedProject,
          usage,
        },
        toolSession,
      ));
    const searchedSeconds = statsPeriodToSeconds(statsPeriod ?? "") ?? Infinity;
    return {
      sideQuests,
      cannotMatch:
        sideQuests !== undefined && searchedSeconds <= ONE_DAY_SECONDS,
    };
  };

  const getSideQuests = async (): Promise<SearchSideQuests> => {
    if (!structured || !hasSearchSideQuests(inputDataset)) {
      return { cannotMatch: false };
    }
    const target = { organizationSlug, regionUrl: params.regionUrl };
    // Self-hosted Sentry may not record accepted data, so its usage can be empty.
    if (
      project &&
      hasSentData(project, inputDataset) &&
      isPublicSentryHost(context.sentryHost || "sentry.io")
    ) {
      return await getNotStoredSideQuests(project, inputDataset);
    }
    const searched = project
      ? { projects: [project], hasMore: false }
      : await tryListProjects(context, target);
    return searched
      ? await buildSearchSideQuests(
          { dataset: inputDataset, ...searched },
          organizationSlug,
          toolSession,
        )
      : { cannotMatch: false };
  };

  // The request runs exactly as written. When Sentry rejects it or nothing
  // matches, the agent only suggests a fix, which the caller can choose to
  // run.
  const dataset = inputDataset;
  let sentryQuery = params.query ?? "";
  let fields =
    dataset === "replays"
      ? []
      : (params.fields ?? defaultFieldsForDataset(dataset));
  const sortParam =
    params.sort?.trim() || defaultSortForFields(dataset, fields);
  // `period`, else the bounds of absolute `timestamp:` filters, so the 14d
  // default doesn't cut them off.
  const timeParams: { statsPeriod?: string; start?: string; end?: string } =
    params.period !== undefined
      ? { statsPeriod: params.period }
      : (timeRangeFromTimestampFilters(params.query) ?? { statsPeriod: "14d" });
  const environment = params.environment;
  const literalTextNote = explicitTimeSeries
    ? null
    : formatLiteralTextQueryNote(
        params.query,
        literalTextQuerySyntaxExample(dataset),
        dataset,
      );

  // Fetched at most once: to flag a requested environment that doesn't exist,
  // and to ground the agent's suggestion.
  let environmentNamesRequest: Promise<string[]> | undefined;
  const getEnvironmentNames = () => {
    environmentNamesRequest ??= fetchEnvironmentNames({
      apiService,
      organizationSlug,
      projectId,
    });
    return environmentNamesRequest;
  };
  const inputReferencesEnvironment =
    environment != null ||
    collectRequestedEnvironments(null, sentryQuery).length > 0;
  const environmentNames = inputReferencesEnvironment
    ? await getEnvironmentNames()
    : [];
  const knownEnvironments = new Set(
    environmentNames.map((name) => name.toLowerCase()),
  );

  // The errors dataset only resolves short IDs under `issue:`.
  if (dataset === "errors") {
    sentryQuery = normalizeNumericIssueFilters(sentryQuery);
  }

  // Flag any requested environment that doesn't exist (checking both the
  // separate field and `environment:` tokens in the query) so the caller can
  // retry with a valid name instead of silently getting zero results.
  const unknownEnvironments =
    knownEnvironments.size > 0
      ? collectRequestedEnvironments(environment, sentryQuery).filter(
          (name) => !knownEnvironments.has(name.toLowerCase()),
        )
      : [];
  const environmentNote =
    unknownEnvironments.length > 0
      ? formatUnknownEnvironmentNote(unknownEnvironments, environmentNames)
      : "";
  const leadingNotes = environmentNote ? [environmentNote] : [];
  // Set when nothing matched and the agent suggested a fix.
  let emptySuggestionNote: string | null = null;
  const notesFor = (resultCount: number): string[] => {
    if (resultCount > 0) {
      return leadingNotes;
    }
    const emptyNote =
      emptySuggestionNote ??
      (literalTextNote ? `**Note:** ${literalTextNote}` : null);
    return emptyNote ? [...leadingNotes, emptyNote] : leadingNotes;
  };
  const suggestFix = async (problem: string): Promise<string | null> =>
    await suggestSearchEventsFix({
      ran: { query: sentryQuery, fields, sort: sortParam },
      dataset,
      problem,
      statsPeriod: params.period,
      environment,
      organizationSlug,
      apiService,
      projectId,
      environmentNames: hasAgentProvider() ? await getEnvironmentNames() : [],
    });
  const suggestForEmptyResult = async () => {
    const suggestion = await suggestFix(EMPTY_RESULT_PROBLEM);
    emptySuggestionNote = suggestion
      ? `**Note:** Nothing matched the request as written. ${suggestion}`
      : null;
  };
  const withLeadingNote = (text: string, resultCount: number): string => {
    const leadingNote = notesFor(resultCount).join("\n\n");
    return leadingNote ? `${leadingNote}\n\n${text}` : text;
  };

  if (dataset === "replays") {
    const replaySort = sortParam || DEFAULT_REPLAY_SORT;
    if (!isValidReplaySort(replaySort)) {
      throw new UserInputError(
        `Invalid replay sort "${replaySort}". Use a supported replay sort like ${DEFAULT_REPLAY_SORT}, -count_errors, -count_rage_clicks, or -duration.`,
      );
    }

    const replayTimeParams: {
      statsPeriod?: string;
      start?: string;
      end?: string;
    } = { ...timeParams };
    if (
      !replayTimeParams.statsPeriod &&
      !replayTimeParams.start &&
      !replayTimeParams.end
    ) {
      replayTimeParams.statsPeriod = DEFAULT_REPLAY_STATS_PERIOD;
    }

    const replays = await apiService.searchReplays({
      organizationSlug,
      query: sentryQuery,
      limit: params.limit,
      projectId,
      sort: replaySort,
      environment: environment ?? undefined,
      ...replayTimeParams,
    });

    const replaySearchUrl = apiService.getReplaysSearchUrl(organizationSlug, {
      query: sentryQuery || undefined,
      projectSlugOrId: projectId,
      environment: environment ?? undefined,
      sort: replaySort,
      ...replayTimeParams,
    });

    getActiveSpan()?.setAttribute(
      "gen_ai.tool.call.result.count",
      replays.length,
    );
    if (replays.length === 0) {
      await suggestForEmptyResult();
    }

    const replayParams = {
      replays,
      inputQuery: params.query || sentryQuery || "recent replays",
      organizationSlug,
      apiService,
      searchUrl: replaySearchUrl,
      replayQuery: sentryQuery,
      sort: replaySort,
      environment,
      timeRange: replayTimeParams,
      executedSearch: {
        dataset,
        query: sentryQuery,
        fields: [],
        sort: replaySort,
        timeRange: replayTimeParams,
      },
      experimentalMode: context.experimentalMode ?? false,
      availableToolNames: context.availableToolNames,
      directToolNames: context.directToolNames,
    };
    if (structured) {
      return buildStructuredReplayResults({
        ...replayParams,
        notes: notesFor(replays.length),
      });
    }
    return withLeadingNote(formatReplayResults(replayParams), replays.length);
  }

  if (explicitTimeSeries) {
    const timeSeriesQuery = applyEnvironmentToEventsQuery(
      dataset,
      sentryQuery,
      environment,
    );
    const [firstAxis, ...otherAxes] = explicitTimeSeries.axes;
    if (!firstAxis) {
      throw new UserInputError("Specify at least one axis in timeSeries.axes.");
    }
    const { yAxis } = firstAxis;
    const yAxes = explicitTimeSeries.axes.map((axis) => axis.yAxis);
    const interval = explicitTimeSeries.interval ?? null;
    // No validateEventsSearch here: it validates the /events/ (discover)
    // request shape — fields + orderby — which is not what a timeseries
    // sends (yAxis + interval, no fields/sort). events-timeseries validates
    // the query server-side, so a bad query still surfaces as an API error.
    // Fetch drops for the same window in parallel with the series: wall-clock
    // cost is max(series, drops), not the sum. The note is appended only when
    // unintentional drops are material.
    const [series, droppedEventsNote] = await Promise.all([
      apiService.getEventsTimeSeries({
        organizationSlug,
        query: timeSeriesQuery,
        axes: [firstAxis, ...otherAxes],
        interval: interval ?? undefined,
        projectId,
        dataset,
        crossEventQueries: params.crossEventQueries,
        ...timeParams,
      }),
      buildDroppedEventsNote({
        apiService,
        organizationSlug,
        projectId,
        dataset: dataset,
        interval,
        timeParams,
        toolAvailable:
          context.availableToolNames?.has("find_dropped_events") ?? false,
      }),
    ]);
    // A series always has buckets, so count the ones with data.
    const pointsWithData = series.timeSeries
      .flatMap((s) => s.values)
      .filter((point) => point.value != null && point.value !== 0).length;
    const { sideQuests } = pointsWithData === 0 ? await getSideQuests() : {};
    const returnedInterval = series.timeSeries[0]?.meta.interval;
    const statsUrl = apiService.getEventsExplorerUrl(
      organizationSlug,
      timeSeriesQuery,
      projectId,
      dataset,
      yAxes,
      `-${yAxis}`,
      yAxes,
      [],
      timeParams.statsPeriod,
      timeParams.start,
      timeParams.end,
      undefined,
      {
        axes: explicitTimeSeries.axes,
        interval: returnedInterval
          ? formatInterval(returnedInterval)
          : interval,
      },
    );
    return buildStructuredTimeSeriesResult({
      dataset,
      sideQuests,
      response: series,
      timeSeries: explicitTimeSeries,
      query: timeSeriesQuery,
      timeRange: timeParams,
      url: statsUrl,
      notes: [
        ...notesFor(pointsWithData),
        ...(droppedEventsNote ? [droppedEventsNote] : []),
      ],
    });
  }

  // Sentry rejects the request if the sort column isn't in the selected
  // fields, so add it with the rule the CLI shares.
  //
  // Note: fields and sortParam use the same function syntax sent to the API.
  fields = ensureSortInFields(fields, sortParam);

  const requestFields = buildRequestFields(dataset, fields);

  sentryQuery = applyEnvironmentToEventsQuery(
    dataset,
    sentryQuery,
    environment,
  );
  const lastValidation = await validateEventsSearch(apiService, {
    organizationSlug,
    dataset,
    fields: requestFields,
    query: sentryQuery,
    sort: sortParam,
    projectId,
    environment: environment ?? undefined,
    ...timeParams,
  });
  recordEventsSearchValidationTelemetry({
    attempt: 0,
    validation: lastValidation,
  });

  const rejectWithSuggestion = async (
    rejection: string,
    error: UserInputError | ApiValidationError,
  ): Promise<never> => {
    const suggestion = await suggestFix(
      `Sentry rejected it as written: ${rejection}`,
    );
    if (!suggestion) {
      throw error;
    }
    const message =
      error instanceof ApiValidationError
        ? error.toUserMessage()
        : error.message;
    throw new UserInputError(appendHints(message, [suggestion]), {
      cause: error,
    });
  };

  if (!lastValidation.valid) {
    const formatted = formatEventsValidationResults(lastValidation);
    // Logs carry custom attributes that vary by project, so an unknown name
    // is often a near miss of a key that exists.
    const unknownAttributeHints =
      formatted && dataset === "logs"
        ? await getUnknownAttributeHints({
            apiService,
            organizationSlug,
            projectId,
            timeParams,
            validation: lastValidation,
            session: {
              experimentalMode: context.experimentalMode ?? false,
              availableToolNames: context.availableToolNames,
              directToolNames: context.directToolNames,
            },
          })
        : [];
    return await rejectWithSuggestion(
      formatted || "Search validation failed.",
      new UserInputError(
        formatted
          ? appendHints(`Search validation failed:\n${formatted}`, [
              ...getFieldRecoveryHints({
                dataset,
                fields: requestFields,
                sort: sortParam,
                detail: formatted,
              }),
              ...unknownAttributeHints,
            ])
          : "Search validation failed.",
      ),
    );
  }

  const finalRequestFields = buildRequestFields(dataset, fields);
  sentryQuery = applyEnvironmentToEventsQuery(
    dataset,
    sentryQuery,
    environment,
  );

  let eventsResponse: Awaited<ReturnType<typeof apiService.searchEvents>>;
  try {
    eventsResponse = await apiService.searchEvents({
      organizationSlug,
      query: sentryQuery,
      fields: finalRequestFields,
      limit: params.limit,
      projectId,
      dataset,
      sort: sortParam,
      crossEventQueries: params.crossEventQueries,
      ...timeParams,
    });
  } catch (error) {
    // The validate endpoint misses some errors-dataset rejections, such as
    // `first_seen()` and sorting by `issue`, so check the final API error too.
    if (!(error instanceof ApiValidationError)) {
      throw error;
    }
    const hints = getFieldRecoveryHints({
      dataset,
      fields: finalRequestFields,
      sort: sortParam,
      detail: error.message,
    });
    return await rejectWithSuggestion(
      error.toUserMessage(),
      hints.length === 0
        ? error
        : new UserInputError(appendHints(error.toUserMessage(), hints), {
            cause: error,
          }),
    );
  }

  const { columns: groupByFields, aggregates: aggregateFunctions } =
    getColumnsAndAggregates(fields);

  function isValidResponse(
    response: unknown,
  ): response is { data?: unknown[] } {
    return typeof response === "object" && response !== null;
  }

  function isValidEventArray(data: unknown): data is Record<string, unknown>[] {
    return (
      Array.isArray(data) &&
      data.every((item) => typeof item === "object" && item !== null)
    );
  }

  if (!isValidResponse(eventsResponse)) {
    throw new Error("Invalid response format from Sentry API");
  }

  const eventData = eventsResponse.data;
  if (!isValidEventArray(eventData)) {
    throw new Error("Invalid event data format from Sentry API");
  }

  getActiveSpan()?.setAttribute(
    "gen_ai.tool.call.result.count",
    eventData.length,
  );
  // Without a group-by, an aggregate that matches nothing is one row of zeros.
  const foundNothing =
    eventData.length === 0 ||
    (groupByFields.length === 0 &&
      aggregateFunctions.length > 0 &&
      eventData.every((row) =>
        aggregateFunctions.every((name) => name in row && !row[name]),
      ));
  const { sideQuests, cannotMatch = false } = foundNothing
    ? await getSideQuests()
    : {};
  if (eventData.length === 0 && !cannotMatch) {
    await suggestForEmptyResult();
  }

  const conversationId = extractConversationIdFromSearchQuery(sentryQuery);
  const explorerUrl = conversationId
    ? apiService.getAIConversationUrl(organizationSlug, conversationId)
    : apiService.getEventsExplorerUrl(
        organizationSlug,
        sentryQuery,
        projectId,
        dataset,
        fields,
        sortParam,
        aggregateFunctions,
        groupByFields,
        timeParams.statsPeriod,
        timeParams.start,
        timeParams.end,
        eventData,
      );

  const formatParams = {
    eventData,
    inputQuery: params.query || sentryQuery || `${dataset} events`,
    apiService,
    organizationSlug,
    explorerUrl,
    sentryQuery,
    fields,
    executedSearch: {
      dataset,
      query: sentryQuery,
      fields,
      sort: sortParam,
      timeRange: timeParams,
    },
    experimentalMode: context.experimentalMode ?? false,
    availableToolNames: context.availableToolNames,
    directToolNames: context.directToolNames,
  };

  if (structured) {
    return buildStructuredEventsResult({
      dataset,
      eventData,
      inputQuery: formatParams.inputQuery,
      explorerUrl,
      sentryQuery,
      fields,
      requestFields: finalRequestFields,
      executedSearch: formatParams.executedSearch,
      notes: cannotMatch ? leadingNotes : notesFor(eventData.length),
      sideQuests,
      cannotMatch,
      session: { apiService, organizationSlug, ...toolSession },
    });
  }

  switch (dataset) {
    case "errors":
      return withLeadingNote(
        formatErrorResults(formatParams),
        eventData.length,
      );
    case "logs":
      return withLeadingNote(formatLogResults(formatParams), eventData.length);
    case "spans":
      return withLeadingNote(formatSpanResults(formatParams), eventData.length);
    case "profiles":
      return withLeadingNote(
        formatProfileResults(formatParams),
        eventData.length,
      );
    default:
      return withLeadingNote(
        formatTraceMetricsResults(formatParams),
        eventData.length,
      );
  }
}
