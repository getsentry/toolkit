import { getColumnsAndAggregates } from "@sentry/toolkit-core/events-fields";
import { getActiveSpan } from "@sentry/core";
import {
  ensureSortInFields,
  resolveEventsSort,
} from "@sentry/toolkit-core/events-sort";
import { z } from "zod";
import { ApiValidationError } from "../../../api-client";
import { setTargetTagsAndAttributes } from "../../../telem/scope";
import { UserInputError } from "../../../errors";
import { hasAgentProvider } from "../../../internal/agents/provider-factory";
import { formatFeedbackSuggestion } from "../../../internal/tool-helpers/feedback-suggestion";
import { withProviderFallback } from "../../../internal/agents/provider-fallback";
import { apiServiceFromContext } from "../../../internal/tool-helpers/api";
import {
  ParamOrganizationSlug,
  ParamPeriod,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../../schema";
import { logWarn } from "../../../telem/logging";
import { scrubSensitiveText } from "../../../telem/sentry";
import type { Scope } from "../../../permissions";
import type { Skill } from "../../../skills";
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
} from "../../../utils/url-utils";
import {
  buildTransformedTimeSeriesParam,
  type TimeSeriesQuery,
} from "../../../utils/time-series";
import {
  fetchEnvironmentNames,
  searchEventsAgent,
  type searchEventsAgentOutputSchema,
} from "./agent";
import {
  RECOMMENDED_FIELDS,
  TRACE_METRICS_SAMPLE_IDENTITY_FIELDS,
} from "./config";
import { buildDroppedEventsNote } from "./dropped-events-note";
import {
  findChangedExplicitFilters,
  formatRanAsWrittenNote,
} from "./explicit-filters";
import { getFieldRecoveryHints } from "./field-hints";
import {
  formatErrorResults,
  formatLogResults,
  formatProfileResults,
  formatSpanResults,
  formatTimeSeriesResults,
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
  buildStructuredTransformedTimeSeriesResult,
  type DatasetSearchStructuredContent,
  type StructuredSearchDataset,
  type TraceItemSearchStructuredContent,
} from "./structured";
import {
  isSeerSearchDataset,
  type SeerSearchTranslation,
  trackAiQueryOutcome,
  translateWithSeer,
} from "./seer";
import {
  formatEventsValidationResults,
  formatQueryRepairNote,
  formatUntranslatedQueryNote,
  isAggregateQuery,
  isFullyStructuredQuery,
  isSemanticFilterDowngrade,
  looksLikeSentrySearchSyntax,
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

type SearchEventsAgentResult = z.output<typeof searchEventsAgentOutputSchema>;

function defaultSortForDataset(dataset: PublicEventsDataset | "replays") {
  return dataset === "replays" ? DEFAULT_REPLAY_SORT : DEFAULT_EVENTS_SORT;
}

/**
 * Default sort for a request run without the agent: the first aggregate or
 * equation, descending, when the fields aggregate. Sorting an aggregate
 * request by `timestamp` would add it as a group-by column.
 */
function defaultSortForFields(
  dataset: PublicEventsDataset | "replays",
  fields: readonly string[],
): string {
  return resolveEventsSort({ fields }).sort ?? defaultSortForDataset(dataset);
}

function untranslatedQuerySyntaxExample(
  dataset: PublicEventsDataset | "replays",
): string {
  if (dataset === "errors") return "level:error";
  if (dataset === "logs") return "severity:error";
  return "environment:production";
}

function defaultFieldsForDataset(dataset: PublicEventsDataset): string[] {
  return RECOMMENDED_FIELDS[normalizeEventsDataset(dataset)].basic;
}

function resolveEventFields({
  dataset,
  explicitFields,
  agentFields,
  trustExplicitFields,
}: {
  dataset: PublicEventsDataset;
  explicitFields?: string[] | null | undefined;
  agentFields?: string[];
  trustExplicitFields: boolean;
}): string[] {
  if (trustExplicitFields && explicitFields && explicitFields.length > 0) {
    return explicitFields;
  }
  if (agentFields && agentFields.length > 0) {
    return agentFields;
  }
  return defaultFieldsForDataset(dataset);
}

function parseAgentTimeRange(
  timeRange: unknown,
): { statsPeriod?: string; start?: string; end?: string } | undefined {
  if (typeof timeRange !== "object" || timeRange === null) {
    return undefined;
  }

  if ("statsPeriod" in timeRange && typeof timeRange.statsPeriod === "string") {
    return { statsPeriod: timeRange.statsPeriod };
  }
  if (
    "start" in timeRange &&
    "end" in timeRange &&
    typeof timeRange.start === "string" &&
    typeof timeRange.end === "string"
  ) {
    return { start: timeRange.start, end: timeRange.end };
  }

  return undefined;
}

const PERIOD_UNIT_MS = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
} as const;

/**
 * Narrow an explicit relative `period` to the agent's absolute range.
 *
 * The agent returns `start`/`end` when the query names a fixed window, often
 * with `period` sent as an outer guard. Keeping only `period` would silently
 * search the whole period. The overlap of the two can only narrow `period`, so
 * it is always safe; without an overlap, `period` is kept.
 */
function narrowPeriodToAgentRange(
  period: string,
  agentRange:
    | { statsPeriod?: string; start?: string; end?: string }
    | undefined,
): { statsPeriod?: string; start?: string; end?: string } {
  const periodMatch = /^(\d+)([mhdw])$/.exec(period);
  if (!agentRange?.start || !agentRange.end || !periodMatch) {
    return { statsPeriod: period };
  }
  const start = Date.parse(agentRange.start);
  const end = Date.parse(agentRange.end);
  const now = Date.now();
  const periodStart =
    now -
    Number(periodMatch[1]) *
      PERIOD_UNIT_MS[periodMatch[2] as keyof typeof PERIOD_UNIT_MS];
  const narrowedStart = Math.max(start, periodStart);
  const narrowedEnd = Math.min(end, now);
  if (
    Number.isNaN(narrowedStart + narrowedEnd) ||
    narrowedStart >= narrowedEnd
  ) {
    return { statsPeriod: period };
  }
  return {
    start:
      narrowedStart === start
        ? agentRange.start
        : new Date(narrowedStart).toISOString(),
    end:
      narrowedEnd === end
        ? agentRange.end
        : new Date(narrowedEnd).toISOString(),
  };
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

function formatEnvironmentFilter(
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

function containsSearchToken(query: string, token: string): boolean {
  const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|\\s)${escapedToken}(?=\\s|$)`).test(query);
}

function preservesSearchTokens(originalQuery: string, repairedQuery: string) {
  return tokenizeSearchQuery(originalQuery).every((token) =>
    containsSearchToken(repairedQuery, token),
  );
}

function choosePreservingRepairedQuery(params: {
  originalQuery: string;
  repairedQuery?: string | null;
  filter?: string | undefined;
  dataset: PublicEventsDataset | "replays";
}): string {
  const originalQuery = params.originalQuery.trim();
  const repairedQuery = params.repairedQuery?.trim();
  if (!repairedQuery) {
    return appendSearchFilter(originalQuery, params.filter);
  }

  if (isSemanticFilterDowngrade(originalQuery, repairedQuery, params.dataset)) {
    return appendSearchFilter(originalQuery, params.filter);
  }

  if (!originalQuery || preservesSearchTokens(originalQuery, repairedQuery)) {
    return appendSearchFilter(repairedQuery, params.filter);
  }

  return appendSearchFilter(originalQuery, params.filter);
}

function buildAgentPrompt(params: {
  query?: string | undefined;
  dataset: PublicEventsDataset | "replays";
  lockDataset?: boolean;
  fields?: string[] | null | undefined;
  sort?: string | null | undefined;
  statsPeriod?: string | undefined;
  environment?: string | string[] | null | undefined;
  rejection?: string | undefined;
}): string {
  return [
    "Translate this Sentry event search request.",
    "The query may be natural language or already-valid Sentry search syntax.",
    ...(params.rejection
      ? [
          `Sentry rejected this request as written: ${params.rejection}`,
          "Change only what the rejection names. Keep every other filter, field, and sort exactly as written.",
        ]
      : []),
    params.lockDataset
      ? `The dataset is fixed to ${params.dataset} by the calling tool. Keep dataset=${params.dataset} and build the query, fields, and sort for it. Preserve valid explicit parameters, but correct query syntax, fields, sort, and time range when they conflict or would fail.`
      : "Preserve valid explicit parameters, but correct dataset, query syntax, fields, sort, and time range when they conflict or would fail.",
    "If the user query already uses Sentry search syntax, treat its filters as authoritative unless validateSearch proves a field is invalid.",
    "Never replace a structured field filter with message/log.body/full-text matching. If no valid attribute exists for an explicit field:value filter, keep the field and let validation fail.",
    "For spans, logs, and metrics, use datasetAttributes to discover likely fields with substringMatch, query, and attributeTypes before dropping or renaming explicit fields.",
    "A broad datasetAttributes result may be truncated, so absence from that preview does not prove an explicit field is invalid.",
    "For non-replay datasets, call validateSearch on the candidate request and fix failures in this same pass before returning.",
    "For non-replay datasets, convert environment parameters into query filters. For replays, keep environment in the separate environment parameter.",
    "",
    `User query: ${params.query || "(empty)"}`,
    "Current parameters:",
    JSON.stringify(
      {
        dataset: params.dataset,
        fields: params.fields ?? null,
        sort: params.sort ?? null,
        statsPeriod: params.statsPeriod ?? null,
        environment: params.environment ?? null,
      },
      null,
      2,
    ),
  ].join("\n");
}

export type SearchEventsDataset = (typeof SEARCH_EVENTS_DATASETS)[number];

export interface SearchEventsParams {
  organizationSlug: string;
  dataset?: SearchEventsDataset | undefined;
  query?: string | undefined;
  fields?: string[] | null | undefined;
  sort?: string | null | undefined;
  projectSlug: string | null;
  environment?: string | string[] | undefined;
  period?: string | undefined;
  regionUrl: string | null;
  limit: number;
  includeExplanation: boolean;
  timeSeries?: z.output<ReturnType<typeof buildTransformedTimeSeriesParam>>;
}

export interface MarkdownSearchEventsOptions {
  /**
   * Keep the caller's dataset even when the embedded agent suggests another.
   * Dataset-specific tools (search_logs, search_traces, ...) set this so a
   * search never returns rows from a different dataset than the tool name.
   */
  lockDataset?: boolean;
  output?: "markdown";
}

/**
 * Returns the payload a dataset tool declares as its `outputSchema` instead
 * of markdown. That schema is per dataset, so the dataset must be locked.
 */
export interface StructuredSearchEventsOptions {
  lockDataset: true;
  output: "structured";
}

export type RunSearchEventsOptions =
  | MarkdownSearchEventsOptions
  | StructuredSearchEventsOptions;

type StructuredSearchEventsOutput =
  | StructuredToolOutput<TraceItemSearchStructuredContent>
  | StructuredToolOutput<SearchReplaysStructuredContent>;

const searchLimitParam = z
  .number()
  .min(1)
  .max(100)
  .default(10)
  .describe("Maximum number of results to return.");

const includeExplanationParam = z
  .boolean()
  .default(false)
  .describe("Explain how the query was translated or repaired.");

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
      .optional()
      .describe(
        "Dataset to search. Always pass it, even for a natural language query; it may be corrected.",
      ),
    query: z
      .string()
      .trim()
      .optional()
      .describe("What to find, in natural language or Sentry search syntax."),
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
    includeExplanation: includeExplanationParam,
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
    query: z
      .string()
      .trim()
      .optional()
      .describe(
        "What to find, in natural language or Sentry search syntax. Put environment, release, and other filters here.",
      ),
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
    includeExplanation: includeExplanationParam,
  };
}

export function buildTraceItemSearchInputSchema(yAxisDescription?: string) {
  return {
    ...buildDatasetSearchInputSchema(),
    timeSeries: buildTransformedTimeSeriesParam(yAxisDescription),
  };
}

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
        "What to find, in natural language or replay search syntax such as count_errors:>0 or url:*checkout*.",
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
    includeExplanation: includeExplanationParam,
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
  skills: Skill[];
  requiredScopes: Scope[];
  annotations: typeof SEARCH_EVENTS_ANNOTATIONS;
  onError(
    error: unknown,
    params: Record<string, unknown>,
    context: ServerContext,
  ): void;
} {
  return {
    skills: ["inspect", "triage", "seer"],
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

/**
 * Shared handler for search_events and the dataset-specific search tools.
 */
interface SeerOutcomeState {
  translation: SeerSearchTranslation | null;
  tracked: boolean;
}

// Only Seer's translations are tracked, not the embedded agent's, and at most
// once per run.
function trackSeerOutcome(
  state: SeerOutcomeState,
  params: SearchEventsParams,
  resultCount: number,
  error: unknown = false,
): void {
  if (
    !state.translation ||
    state.tracked ||
    !isSeerSearchDataset(params.dataset)
  ) {
    return;
  }
  state.tracked = true;
  trackAiQueryOutcome({
    dataset: normalizeEventsDataset(params.dataset),
    mode: state.translation.mode,
    organization: {
      slug: params.organizationSlug,
      features: state.translation.organizationFeatures,
    },
    resultCount,
    runId: state.translation.runId,
    error:
      typeof error === "boolean" ||
      typeof error === "string" ||
      error instanceof Error
        ? error
        : true,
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
 * schema. That holds because structured runs lock the dataset and each row's
 * links come from that dataset's `defineDatasetConfig`.
 */
export function runSearchEvents<TDataset extends StructuredSearchDataset>(
  params: SearchEventsParams & { dataset: TDataset },
  context: ServerContext,
  options: StructuredSearchEventsOptions,
): Promise<StructuredToolOutput<DatasetSearchStructuredContent<TDataset>>>;
export async function runSearchEvents(
  params: SearchEventsParams,
  context: ServerContext,
  options: RunSearchEventsOptions = {},
): Promise<string | StructuredToolOutput> {
  // Any failure after Seer translates the query counts as `error_on_load`.
  const seerOutcome: SeerOutcomeState = { translation: null, tracked: false };
  try {
    return await executeSearchEvents(params, context, options, seerOutcome);
  } catch (error) {
    trackSeerOutcome(seerOutcome, params, 0, error);
    throw error;
  }
}

/** A request that Sentry rejected as written, retried through the agent. */
type QueryRepair = {
  /** Sentry's reason, passed to the agent and shown in the result note. */
  rejection: string;
  /** Thrown if the repaired request fails too. */
  error: unknown;
};

async function executeSearchEvents(
  params: SearchEventsParams,
  context: ServerContext,
  options: RunSearchEventsOptions,
  seerOutcome: SeerOutcomeState,
  repair?: QueryRepair,
): Promise<string | StructuredSearchEventsOutput> {
  const lockDataset = options.lockDataset === true;
  const structured = options.output === "structured";
  const apiService = apiServiceFromContext(context, {
    regionUrl: params.regionUrl ?? undefined,
  });
  const organizationSlug = params.organizationSlug;

  setTargetTagsAndAttributes(params);

  const inputDataset = params.dataset ?? "errors";
  const explicitTimeSeries = params.timeSeries;
  if (
    explicitTimeSeries &&
    (!structured || !isTraceItemDataset(inputDataset))
  ) {
    throw new UserInputError(
      "Use search_traces, search_logs, or search_metrics for transformed time series.",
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
  const hasStructuredQuery = looksLikeSentrySearchSyntax(
    params.query,
    inputDataset,
  );
  const canApplyEnvironmentFilter =
    inputDataset !== "replays" &&
    isTraceItemDataset(inputDataset) &&
    hasStructuredQuery;

  // Other tools take lowercase `all` for every project, so agents pass it
  // here too. It means the same thing as no project.
  const projectSlug = params.projectSlug === "all" ? null : params.projectSlug;
  let projectId: string | undefined;
  if (projectSlug) {
    const project = await apiService.getProject({
      organizationSlug,
      projectSlugOrId: projectSlug,
    });
    projectId = String(project.id);
  }

  let dataset: PublicEventsDataset | "replays";
  let sentryQuery: string;
  let fields: string[];
  let sortParam: string;
  let timeParams: { statsPeriod?: string; start?: string; end?: string };
  // The time range of the request as written: `period`, else the bounds of
  // absolute `timestamp:` filters, so the 14d default doesn't cut them off.
  const writtenTimeParams =
    params.period !== undefined
      ? { statsPeriod: params.period }
      : (timeRangeFromTimestampFilters(params.query) ?? { statsPeriod: "14d" });
  let explanation: string | undefined;
  let environment: string | string[] | null | undefined = params.environment;
  let timeSeries: TimeSeriesQuery | null = explicitTimeSeries ?? null;
  // Set only when the query ran as-is; shown when it then matches nothing.
  let untranslatedQueryNote: string | null = null;
  // Set when a mixed query ran as written because its translation changed
  // the caller's explicit filters.
  let ranAsWrittenNote: string | null = null;

  const explicitSort = params.sort?.trim() || undefined;
  const hasExplicitDataset = params.dataset !== undefined;
  const hasExplicitFields = hasFields(params.fields);
  const hasExplicitSort = explicitSort !== undefined;
  const hasExplicitTraceItemDataset =
    hasExplicitDataset && isTraceItemDataset(inputDataset);
  const shouldTrustStructuredTraceSearch =
    hasStructuredQuery && hasExplicitTraceItemDataset;
  const environmentFilter = formatEnvironmentFilter(params.environment);
  const explicitStructuredTraceQuery = shouldTrustStructuredTraceSearch
    ? appendSearchFilter(params.query ?? "", environmentFilter)
    : (params.query ?? "");
  // A query written entirely in Sentry syntax for a known dataset runs as
  // written, so the caller's filters are never changed when Sentry would
  // accept them. Only a request that Sentry rejects goes to the agent.
  const runAsWritten =
    repair === undefined &&
    inputDataset !== "replays" &&
    (hasExplicitDataset || lockDataset) &&
    isFullyStructuredQuery(params.query, inputDataset);
  const canRunWithoutAgent =
    explicitTimeSeries !== undefined ||
    runAsWritten ||
    (shouldTrustStructuredTraceSearch && hasExplicitFields && hasExplicitSort);

  // Fetch the org's real environments once: used to ground the agent prompt
  // (below) and to flag any requested environment that doesn't exist. Skipped
  // only when nothing references an environment — including a structured query
  // that skips the agent but puts `environment:` in the query string.
  // Seer only translates into the dataset it is given, so it runs only when
  // one is explicit. It only sees the natural language query, so skip it for
  // structured queries and explicit fields or sort, which the embedded agent
  // preserves. Like the UI, an explicit environment is added to Seer's query
  // afterwards.
  const seerTranslation =
    params.query &&
    !explicitTimeSeries &&
    isSeerSearchDataset(params.dataset) &&
    !hasStructuredQuery &&
    !hasExplicitFields &&
    !hasExplicitSort
      ? await translateWithSeer({
          apiService,
          organizationSlug,
          projectId,
          dataset: params.dataset,
          query: params.query,
        })
      : null;
  seerOutcome.translation = seerTranslation;
  // Without a project, Sentry only searches projects whose teams the user
  // belongs to, and rejects the search when there are none. `-1` searches
  // every project the user can access, as the UI's "All Projects" does.
  if (!projectId) {
    projectId = "-1";
  }

  if (
    !hasAgentProvider() &&
    inputDataset !== "replays" &&
    params.environment &&
    !canApplyEnvironmentFilter &&
    !seerTranslation
  ) {
    throw new UserInputError(
      "The `environment` parameter is only supported for dataset='replays'. For other datasets, include environment filtering in the query string instead.",
    );
  }

  const willRunAgent =
    hasAgentProvider() &&
    !seerTranslation &&
    (repair !== undefined || !canRunWithoutAgent);
  const inputReferencesEnvironment =
    params.environment != null ||
    collectRequestedEnvironments(null, params.query ?? "").length > 0;
  const environmentNames =
    willRunAgent || inputReferencesEnvironment
      ? await fetchEnvironmentNames({
          apiService,
          organizationSlug,
          projectId,
        })
      : [];
  const knownEnvironments = new Set(
    environmentNames.map((name) => name.toLowerCase()),
  );

  // True only when Seer or the embedded agent actually rewrote the query.
  let queryTranslated = Boolean(seerTranslation);
  if (seerTranslation) {
    dataset = inputDataset;
    sentryQuery = seerTranslation.query;
    fields = seerTranslation.fields;
    sortParam = seerTranslation.sort;
    // Seer never sees `period`, so an explicit one wins over its time range.
    timeParams =
      params.period !== undefined
        ? { statsPeriod: params.period }
        : seerTranslation.timeParams;
    explanation = seerTranslation.explanation;
    if (seerTranslation.timeSeries) {
      const { yAxis, interval } = seerTranslation.timeSeries;
      timeSeries = { axes: [{ yAxis }], interval };
    }
  } else if (willRunAgent) {
    queryTranslated = true;
    const parsed = await withProviderFallback<SearchEventsAgentResult>({
      operation: "search_events.rewrite",
      onFallback: () => {
        queryTranslated = false;
      },
      fallback: () => ({
        dataset: inputDataset,
        query: params.query ?? "",
        fields:
          inputDataset === "replays"
            ? []
            : (params.fields ?? defaultFieldsForDataset(inputDataset)),
        sort: explicitSort || defaultSortForDataset(inputDataset),
        environment: params.environment ?? null,
        timeSeries: null,
        timeRange: { statsPeriod: params.period ?? "14d" },
        explanation: "",
      }),
      run: async () =>
        (
          await searchEventsAgent({
            query: buildAgentPrompt({
              query: params.query,
              dataset: inputDataset,
              lockDataset,
              fields: params.fields,
              sort: params.sort,
              statsPeriod: params.period,
              environment: params.environment,
              rejection: repair?.rejection,
            }),
            organizationSlug,
            apiService,
            projectId,
            environmentNames,
          })
        ).result,
    });
    // A repair may change whatever Sentry rejected, including fields and sort.
    const shouldTrustExplicitSearchParams =
      repair === undefined &&
      (shouldTrustStructuredTraceSearch ||
        (hasStructuredQuery &&
          (lockDataset || parsed.dataset === inputDataset)));

    if (parsed.timeSeries) {
      const { yAxis, interval } = parsed.timeSeries;
      timeSeries = { axes: [{ yAxis }], interval };
    }

    // Time series requests use yAxis/interval, so sort is not required.
    if (
      !timeSeries &&
      !parsed.sort.trim() &&
      !(shouldTrustExplicitSearchParams && hasExplicitSort)
    ) {
      throw new UserInputError(
        `Search Events Agent response missing required 'sort' parameter. Received: ${JSON.stringify(parsed, null, 2)}. The agent must specify how to sort results (e.g., '-timestamp' for newest first).`,
      );
    }

    // Dataset-specific tools never switch datasets, even if the agent asks.
    dataset =
      repair || lockDataset || shouldTrustStructuredTraceSearch
        ? inputDataset
        : parsed.dataset;
    if (repair) {
      // A repair never trades a structured filter for full-text matching.
      // It also never drops the whole query, which would run unfiltered. The
      // query may stay the same when the repair fixes only fields or sort.
      const repairedQuery = parsed.query.trim();
      if (
        (!repairedQuery && (params.query ?? "").trim() !== "") ||
        isSemanticFilterDowngrade(params.query ?? "", repairedQuery, dataset)
      ) {
        throw repair.error;
      }
      sentryQuery = repairedQuery;
    } else if (shouldTrustStructuredTraceSearch) {
      sentryQuery = choosePreservingRepairedQuery({
        originalQuery: params.query ?? "",
        repairedQuery: parsed.query,
        filter: environmentFilter,
        dataset,
      });
    } else if (
      looksLikeSentrySearchSyntax(params.query, dataset) &&
      isSemanticFilterDowngrade(params.query ?? "", parsed.query || "", dataset)
    ) {
      sentryQuery = params.query ?? "";
    } else {
      sentryQuery = parsed.query || "";
      // The caller's explicit filters are authoritative: if the translation
      // changed them, run the caller's query instead of patching the agent's.
      const changed =
        dataset === inputDataset
          ? findChangedExplicitFilters({
              originalQuery: params.query ?? "",
              translatedQuery: sentryQuery,
              dataset,
              allowKeyRenames: true,
            })
          : null;
      if (changed) {
        ranAsWrittenNote = formatRanAsWrittenNote({
          query: params.query ?? "",
          translatedQuery: sentryQuery,
          changed,
        });
        sentryQuery = params.query ?? "";
      }
    }
    sortParam =
      shouldTrustExplicitSearchParams && explicitSort
        ? explicitSort
        : parsed.sort.trim() || defaultSortForDataset(dataset);
    explanation = parsed.explanation;
    environment = params.environment ?? parsed.environment;

    const agentTimeRange = parseAgentTimeRange(parsed.timeRange);
    // With no time range from the agent, keep the time range as written.
    timeParams =
      shouldTrustExplicitSearchParams && params.period !== undefined
        ? narrowPeriodToAgentRange(params.period, agentTimeRange)
        : (agentTimeRange ?? writtenTimeParams);

    if (dataset === "replays") {
      fields = [];
    } else {
      fields = resolveEventFields({
        dataset,
        explicitFields: params.fields,
        agentFields: parsed.fields,
        trustExplicitFields: shouldTrustExplicitSearchParams,
      });
    }
  } else {
    dataset = inputDataset;
    sentryQuery = shouldTrustStructuredTraceSearch
      ? explicitStructuredTraceQuery
      : (params.query ?? "");
    timeParams = writtenTimeParams;
    fields =
      dataset === "replays"
        ? []
        : (params.fields ?? defaultFieldsForDataset(dataset));
    sortParam = explicitSort || defaultSortForFields(dataset, fields);
    const untranslatedNote = explicitTimeSeries
      ? null
      : formatUntranslatedQueryNote(
          params.query,
          untranslatedQuerySyntaxExample(dataset),
          dataset,
        );
    untranslatedQueryNote = untranslatedNote
      ? `**Note:** ${untranslatedNote}`
      : null;
  }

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
  // The caller chose the project (or the session is scoped to it), so Seer's
  // wider scope is only suggested. Scoped sessions can't change the project.
  const suggestedProjectIds = context.constraints.projectSlug
    ? []
    : (seerTranslation?.suggestedProjectIds ?? []);
  const projectSuggestionNote =
    suggestedProjectIds.length > 0
      ? `**Note:** Seer suggested also searching project IDs ${suggestedProjectIds.join(", ")}, for example other services in the same trace. Omit \`projectSlug\` to search all accessible projects.`
      : "";
  const repairNote = repair
    ? formatQueryRepairNote({
        originalQuery: params.query ?? "",
        rejection: repair.rejection,
        query: sentryQuery,
      })
    : null;
  const leadingNotes = [
    repairNote,
    seerTranslation?.warning,
    ranAsWrittenNote,
    environmentNote,
    projectSuggestionNote,
  ].filter((note): note is string => Boolean(note));
  // An empty result after Seer or the embedded agent translated the query may
  // be a bad translation. An unknown environment already explains it.
  const emptyTranslationFeedbackNote =
    queryTranslated && !environmentNote
      ? formatFeedbackSuggestion(
          "If this stays empty after you broaden the query and you expected matching data",
          context,
        )
      : null;
  const notesFor = (resultCount: number): string[] => {
    if (resultCount > 0) {
      return leadingNotes;
    }
    return [
      ...leadingNotes,
      ...(untranslatedQueryNote ? [untranslatedQueryNote] : []),
      ...(emptyTranslationFeedbackNote ? [emptyTranslationFeedbackNote] : []),
    ];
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

    const replayParams = {
      replays,
      inputQuery: params.query || sentryQuery || "recent replays",
      includeExplanation: params.includeExplanation,
      organizationSlug,
      apiService,
      searchUrl: replaySearchUrl,
      replayQuery: sentryQuery,
      sort: replaySort,
      environment,
      explanation,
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

  if (timeSeries) {
    const timeSeriesQuery = applyEnvironmentToEventsQuery(
      dataset,
      sentryQuery,
      environment,
    );
    const [firstAxis, ...otherAxes] = timeSeries.axes;
    if (!firstAxis) {
      throw new UserInputError("Specify at least one axis in timeSeries.axes.");
    }
    const { yAxis } = firstAxis;
    const yAxes = timeSeries.axes.map((axis) => axis.yAxis);
    const interval = timeSeries.interval ?? null;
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
    trackSeerOutcome(seerOutcome, params, pointsWithData);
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
      explicitTimeSeries && {
        axes: explicitTimeSeries.axes,
        interval: returnedInterval
          ? formatInterval(returnedInterval)
          : interval,
      },
    );
    if (explicitTimeSeries) {
      return buildStructuredTransformedTimeSeriesResult({
        dataset,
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
    if (structured) {
      return buildStructuredTimeSeriesResult({
        dataset,
        series,
        yAxis,
        interval,
        inputQuery: params.query || timeSeriesQuery,
        includeExplanation: params.includeExplanation,
        explanation,
        query: timeSeriesQuery,
        timeRange: timeParams,
        url: statsUrl,
        notes: droppedEventsNote
          ? [...notesFor(pointsWithData), droppedEventsNote]
          : notesFor(pointsWithData),
        session: {
          apiService,
          organizationSlug,
          experimentalMode: context.experimentalMode ?? false,
          availableToolNames: context.availableToolNames,
          directToolNames: context.directToolNames,
        },
        projectSlug,
        regionUrl: params.regionUrl,
      });
    }
    const timeSeriesOutput = formatTimeSeriesResults({
      series,
      yAxis,
      interval,
      inputQuery: params.query || timeSeriesQuery,
      includeExplanation: params.includeExplanation,
      explanation,
      timeRange: timeParams,
      url: statsUrl,
    });
    return withLeadingNote(
      droppedEventsNote
        ? `${timeSeriesOutput}\n\n${droppedEventsNote}`
        : timeSeriesOutput,
      pointsWithData,
    );
  }

  // Sentry rejects the request if the sort column isn't in the selected
  // fields. The embedded agent's schema enforces this, but the handler can
  // recombine the caller's explicit fields with a default or explicit sort
  // that the agent never saw — so re-check here with the rule the CLI shares.
  //
  // Note: fields and sortParam use the same function syntax sent to the API.
  fields = ensureSortInFields(fields, sortParam);

  const requestFields = buildRequestFields(dataset, fields);

  // Final gate only. The agent should already have used validateSearch while
  // constructing the request; the handler does not run a second repair agent.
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

  // Retry a request that ran as written through the agent once, with
  // Sentry's reason. If the repair fails too, report the original rejection.
  const repairOrThrow = (rejection: string, error: unknown) => {
    if (repair) {
      throw repair.error;
    }
    if (!runAsWritten || !hasAgentProvider()) {
      throw error;
    }
    return executeSearchEvents(params, context, options, seerOutcome, {
      rejection,
      error,
    });
  };

  if (!lastValidation.valid) {
    const formatted = formatEventsValidationResults(lastValidation);
    return await repairOrThrow(
      formatted || "Search validation failed.",
      new UserInputError(
        formatted
          ? appendHints(
              `Search validation failed:\n${formatted}`,
              getFieldRecoveryHints({
                dataset,
                fields: requestFields,
                sort: sortParam,
                detail: formatted,
              }),
            )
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
      crossEventQueries: seerTranslation?.crossEventQueries,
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
    return await repairOrThrow(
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
  trackSeerOutcome(seerOutcome, params, eventData.length);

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
    includeExplanation: params.includeExplanation,
    apiService,
    organizationSlug,
    explorerUrl,
    sentryQuery,
    fields,
    explanation,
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
      includeExplanation: params.includeExplanation,
      explanation,
      explorerUrl,
      sentryQuery,
      fields,
      requestFields: finalRequestFields,
      executedSearch: formatParams.executedSearch,
      notes: notesFor(eventData.length),
      session: {
        apiService,
        organizationSlug,
        experimentalMode: formatParams.experimentalMode,
        availableToolNames: context.availableToolNames,
        directToolNames: context.directToolNames,
      },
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
