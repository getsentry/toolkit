/**
 * sentry <noun> explore
 *
 * Query aggregate data of one dataset using the Sentry Explore/Events API:
 * `event explore` (errors), `span explore`, `log explore`, `metric explore`,
 * and `replay explore`. Each is built by {@link buildExploreCommand}. The
 * hidden `sentry explore` takes `--dataset` and runs the matching one.
 */

import {
  isAggregateFieldOrEquation,
  isEquation,
  isTracemetricsAggregate,
} from "@sentry/toolkit-core/events-fields";
import { resolveEventsSort } from "@sentry/toolkit-core/events-sort";
import type { SentryContext } from "../context.js";
import {
  type CrossEventQueries,
  EXPLORE_TOP_EVENTS,
  isReplaySortValue,
  listReplays,
  MAX_TOP_EVENTS,
  REPLAY_SORT_FIELDS,
  queryEvents,
  queryEventsTimeSeries,
  queryMetricsMeta,
} from "../lib/api-client.js";
import { sentry } from "../lib/app-identity.js";
import { validateLimit } from "../lib/arg-parsing.js";
import {
  choiceParser,
  DATASET_FIELDS,
  type DatasetCompletion,
  fieldOrAggregateParser,
  parseEnvironmentList,
  parseText,
  textParser,
} from "../lib/completion-target.js";
import {
  advancePaginationState,
  buildPaginationContextKey,
  hasPreviousPage,
  resolveCursor,
} from "../lib/db/pagination.js";
import {
  buildDatasetParser,
  datasetDisplayName,
  type ExploreDataset,
  isEventsDataset,
} from "../lib/datasets.js";
import { toSearchQueryError, ValidationError } from "../lib/errors.js";
import { toExploreFieldError } from "../lib/explore-errors.js";
import {
  resolveTimeSeriesInterval,
  TIME_SERIES_ALIASES,
  TIME_SERIES_FLAG,
  timeSeriesFlagInterval,
} from "../lib/time-series.js";
import {
  type ExploreTimeSeriesData,
  formatExploreTimeSeriesHuman,
  exploreTimeSeriesJson,
} from "../lib/formatters/explore-timeseries.js";
import { filterFields } from "../lib/formatters/json.js";
import { buildMetaColumns } from "../lib/formatters/meta-table.js";
import { CommandOutput } from "../lib/formatters/output.js";
import { formatTable } from "../lib/formatters/table.js";
import {
  appendQueryHint,
  appendSortHint,
  buildListCommand,
  LIST_MAX_LIMIT,
  ORG_ALL_TARGET_BRIEF,
  PERIOD_ALIASES,
  paginationHint,
  targetPatternExplanation,
} from "../lib/list-command.js";
import { logger } from "../lib/logger.js";
import { serverOf } from "../lib/org-server.js";
import {
  parseMetricAggregate,
  resolveMetricField,
  VALID_AGGS,
} from "../lib/metrics-transform.js";
import { withProgress } from "../lib/polling.js";
import {
  DEFAULT_REPLAY_EXPLORE_FIELDS,
  getReplayFieldValue,
  getReplayRequestFields,
  isSupportedReplayField,
  listSupportedReplayFields,
  parseReplayEnvironmentFilter,
} from "../lib/replay-search.js";
import { resolveLogProjectId } from "../lib/resolve-target.js";
import {
  type MetricArguments,
  metricArguments,
  resolveMetricArguments,
} from "./metric/arguments.js";
import { sanitizeQuery } from "../lib/search-query.js";
import { shellQuote } from "../lib/utils.js";
import {
  type OrgOptionalTarget,
  orgOptionalTarget,
} from "../lib/target-positional.js";
import {
  appendPeriodHint,
  PERIOD_BRIEF,
  parsePeriod,
  serializeTimeRange,
  type TimeRange,
  type TimeRangeApiParams,
  timeRangeToApiParams,
} from "../lib/time-range.js";

const log = logger.withTag("explore");

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default fields when none specified — top errors view */
const DEFAULT_FIELDS = ["title", "count()"];
const DEFAULT_TRANSACTION_FIELDS = ["transaction", "count()"];
const LEGACY_TRANSACTION_DATASETS = new Set(["transaction", "transactions"]);
const IS_TRANSACTION_FILTER = "is_transaction:true";

/** Default dataset */
const DEFAULT_DATASET = "errors";
const DEFAULT_REPLAY_SORT = "-started_at";

/** Default time period */
const DEFAULT_PERIOD = "24h";

/** Command key for pagination cursor storage */
const PAGINATION_KEY = "explore";

const DATASETS = buildDatasetParser(
  ["errors", "spans", "tracemetrics", "logs", "replays"],
  [...LEGACY_TRANSACTION_DATASETS],
);

/**
 * What `--field` completes on each dataset: attribute or tag keys and
 * aggregates, or the replay fields the CLI renders. `transaction(s)`
 * queries spans.
 */
const FIELD_COMPLETION: DatasetCompletion = {
  datasets: {
    ...DATASET_FIELDS,
    replays: { fields: listSupportedReplayFields() },
  },
  aliases: {
    ...DATASETS.aliases,
    ...Object.fromEntries(
      [...LEGACY_TRANSACTION_DATASETS].map((name) => [name, "spans"]),
    ),
  },
  default: DEFAULT_DATASET,
};

/** What `--sort` completes: `--field`'s, but replays sort by their own fields. */
const SORT_COMPLETION: DatasetCompletion = {
  ...FIELD_COMPLETION,
  datasets: {
    ...FIELD_COMPLETION.datasets,
    replays: { fields: REPLAY_SORT_FIELDS },
  },
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ExploreFlags = {
  readonly field?: string[];
  /** `metric explore` only. */
  readonly metric?: string;
  /** Deprecated: the aggregation now goes in the metric, `p95(<metric>)`. */
  readonly agg?: string;
  readonly environment?: readonly string[];
  readonly query?: string;
  readonly sort?: string;
  readonly period: TimeRange;
  readonly limit?: number;
  /** Bucket duration or "auto"; omitted for tabular output. */
  readonly "time-series"?: string;
  /** `span explore` only: `<spans|logs|metrics>:<query>` each. */
  readonly "cross-query"?: readonly string[];
  readonly cursor?: string;
  readonly json: boolean;
  readonly fresh: boolean;
  readonly fields?: string[];
};

/** Data yielded by the explore command for both JSON and human output */
type ExploreData = {
  data: Record<string, unknown>[];
  meta?:
    | {
        fields?: Record<string, string> | undefined;
        units?: Record<string, string | null> | undefined;
      }
    | undefined;
  hasMore: boolean;
  hasPrev: boolean;
  nextCursor?: string | null | undefined;
  dataset: string;
  org: string;
  /** Project filter, when target was `org/project` */
  project?: string | undefined;
  /** The fields the user requested, in their original order — drives column order */
  requestedFields: string[];
};

/** Data yielded for an aggregate query: the table and the chart of the same query. */
type ExploreTableAndChartData = {
  table: ExploreData;
  timeSeries: ExploreTimeSeriesData;
};

// ---------------------------------------------------------------------------
// Flag parsing
// ---------------------------------------------------------------------------

/**
 * Parse --limit flag. Capped at {@link LIST_MAX_LIMIT} (1000).
 * `queryEvents` auto-paginates when the limit exceeds the API's per-page cap.
 */
function parseLimit(value: string): number {
  return validateLimit(value, 1, LIST_MAX_LIMIT);
}

/** Infer a Discover-style column type for a replay field (used for table alignment). */
function inferReplayFieldType(field: string): string {
  if (field === "duration") {
    return "duration";
  }
  if (field === "activity" || field.startsWith("count_")) {
    return "integer";
  }
  return "string";
}

function buildReplayExploreResponse(
  fields: string[],
  replays: Awaited<ReturnType<typeof listReplays>>["data"],
): { data: Record<string, unknown>[]; meta: NonNullable<ExploreData["meta"]> } {
  return {
    data: replays.map((replay) =>
      Object.fromEntries(
        fields.map((field) => [field, getReplayFieldValue(replay, field)]),
      ),
    ),
    meta: {
      fields: Object.fromEntries(
        fields.map((field) => [field, inferReplayFieldType(field)]),
      ),
      units: Object.fromEntries(
        fields.map((field) => [field, field === "duration" ? "s" : null]),
      ),
    },
  };
}

// ---------------------------------------------------------------------------
// Output formatters
// ---------------------------------------------------------------------------

/**
 * Determine the column order for the table.
 *
 * Preserves the user's `--field` order, then appends any extra fields the
 * API returned that weren't in the request (rare, but possible for derived
 * fields like equations). Falls back to API response keys when no requested
 * fields are available.
 */
function orderFieldNames(
  requestedFields: string[],
  data: ExploreData,
): string[] {
  const apiFields = data.meta?.fields
    ? Object.keys(data.meta.fields)
    : Object.keys(data.data[0] ?? {});

  if (requestedFields.length === 0) {
    return apiFields;
  }

  const apiSet = new Set(apiFields);
  const ordered = requestedFields.filter((f) => apiSet.has(f));
  // Append any API-returned fields that weren't requested (preserves API order)
  const requestedSet = new Set(ordered);
  for (const f of apiFields) {
    if (!requestedSet.has(f)) {
      ordered.push(f);
    }
  }
  return ordered;
}

/**
 * Format explore results for human-readable terminal output. An aggregate
 * query shows its chart above its table, as the Explore page does.
 */
function formatExploreHuman(
  data: ExploreData | ExploreTableAndChartData,
): string {
  if ("table" in data) {
    const chart = formatExploreTimeSeriesHuman({
      ...data.timeSeries,
      dataset: datasetDisplayName(data.timeSeries.dataset),
    });
    return `${chart}\n\n${formatExploreTable(data.table)}`;
  }
  const scope = data.project ? `${data.org}/${data.project}` : data.org;
  const table = formatExploreTable(data);
  return data.data.length === 0
    ? table
    : `Querying ${datasetDisplayName(data.dataset)} in ${scope}:\n\n${table}`;
}

/** Format the rows of an explore table, or say why there are none. */
function formatExploreTable(data: ExploreData): string {
  if (data.data.length === 0) {
    // Empty page mid-pagination (more or prev pages exist) vs. truly no results.
    return data.hasMore || data.hasPrev
      ? "No results on this page."
      : "No results matched the query.";
  }

  const fieldNames = orderFieldNames(data.requestedFields, data);
  const columns = buildMetaColumns(
    fieldNames,
    data.meta?.fields,
    data.meta?.units,
  );

  return formatTable(data.data, columns);
}

/**
 * Transform explore results for JSON output. An aggregate query returns
 * `{ table, timeSeries }`; `--fields` picks the table's columns.
 */
function jsonTransformExplore(
  data: ExploreData | ExploreTableAndChartData,
  fields?: string[],
): unknown {
  if ("table" in data) {
    return {
      table: jsonTransformExploreTable(data.table, fields),
      timeSeries: exploreTimeSeriesJson(data.timeSeries),
    };
  }
  return jsonTransformExploreTable(data, fields);
}

/** The JSON envelope of an explore table. */
function jsonTransformExploreTable(
  data: ExploreData,
  fields: string[] | undefined,
): Record<string, unknown> {
  const items =
    fields && fields.length > 0
      ? data.data.map((row) => filterFields(row, fields))
      : data.data;

  const envelope: Record<string, unknown> = {
    data: items,
    meta: data.meta,
    hasMore: data.hasMore,
    hasPrev: data.hasPrev,
    dataset: data.dataset,
  };
  if (
    data.nextCursor !== null &&
    data.nextCursor !== undefined &&
    data.nextCursor !== ""
  ) {
    envelope["nextCursor"] = data.nextCursor;
  }
  return envelope;
}

// ---------------------------------------------------------------------------
// Pagination hints
// ---------------------------------------------------------------------------

/** Default table row limit, also omitted from pagination hints. */
const DEFAULT_LIMIT = 25;

function defaultFieldsForDataset(dataset: string): readonly string[] {
  return dataset === "replays" ? DEFAULT_REPLAY_EXPLORE_FIELDS : DEFAULT_FIELDS;
}

/** Append non-default --field flags to hint parts */
function appendFieldHints(
  parts: string[],
  rawFields: string[] | undefined,
  dataset: string,
  metricActive: boolean,
): void {
  const fields = rawFields ?? [];
  const fieldList = metricActive
    ? fields.filter((f) => !isAggregateFieldOrEquation(f))
    : fields;
  const defaults = defaultFieldsForDataset(dataset).join(",");
  if (fieldList.join(",") !== defaults && fieldList.length > 0) {
    for (const f of fieldList) {
      parts.push(`-F ${shellQuote(f)}`);
    }
  }
}

/** Append active non-default flags to a base command string */
function appendFlagHints(
  base: string,
  dataset: string,
  flags: Pick<
    ExploreFlags,
    | "environment"
    | "sort"
    | "query"
    | "period"
    | "field"
    | "limit"
    | "metric"
    | "time-series"
    | "cross-query"
  >,
): string {
  const parts: string[] = [];
  const defaultSort = dataset === "replays" ? DEFAULT_REPLAY_SORT : undefined;
  appendSortHint(parts, flags.sort, defaultSort);
  appendQueryHint(parts, flags.query);
  appendFieldHints(parts, flags.field, dataset, !!flags.metric);
  if (flags.limit !== undefined && flags.limit !== DEFAULT_LIMIT) {
    parts.push(`--limit ${flags.limit}`);
  }
  if (flags.environment && flags.environment.length > 0) {
    for (const environment of flags.environment) {
      parts.push(`-e "${environment}"`);
    }
  }
  for (const query of flags["cross-query"] ?? []) {
    parts.push(`--cross-query ${shellQuote(query)}`);
  }
  appendPeriodHint(parts, flags.period, DEFAULT_PERIOD);
  // Keep the chart's bucket size on the next page.
  const timeSeries = flags["time-series"];
  if (timeSeries !== undefined && timeSeries !== "auto") {
    parts.push(`--time-series ${timeSeries}`);
  }
  return parts.length > 0 ? `${base} ${parts.join(" ")}` : base;
}

/**
 * Validate that aggregate fields use the tracemetrics format when querying
 * the `tracemetrics` dataset. Standard aggregates like `count()` or
 * `avg(measurements.fcp)` are invalid — the API requires the four-part
 * comma-separated format: `aggregation(value,metric_name,metric_type,unit)`.
 * Conditional aggregates prepend a filter; equations are validated by the backend.
 */
function validateMetricsFields(fieldList: string[]): void {
  const badAggs = fieldList.filter(
    (f) =>
      isAggregateFieldOrEquation(f) &&
      !isEquation(f) &&
      !isTracemetricsAggregate(f),
  );
  if (badAggs.length === 0) {
    return;
  }

  throw new ValidationError(
    `Invalid metrics aggregate${badAggs.length > 1 ? "s" : ""}: ${badAggs.join(", ")}\n\n` +
      "The metrics dataset requires the format: aggregation(value,metric_name,metric_type,unit)\n\n" +
      "Examples:\n" +
      `  ${sentry`metric explore my-org/ -F "sum(value,llm.token_usage,distribution,none)"`}\n` +
      `  ${sentry`metric explore my-org/ -F gen_ai.request.model -F "avg(value,cache.hit_rate,distribution,none)"`}\n\n` +
      "Parameters:\n" +
      '  - value: literal string "value"\n' +
      "  - metric_name: the metric name emitted by the SDK (e.g., llm.token_usage)\n" +
      "  - metric_type: distribution, gauge, counter, or set\n" +
      "  - unit: none, byte, second, millisecond, etc.",
    "field",
  );
}

/**
 * Refuse aggregates on `@local`, which computes none, with the same command
 * in plain fields. The default columns include one, so a bare
 * `event explore @local/<session>` ends here. Other datasets are the daemon's
 * to refuse.
 */
function validatePlainFields(
  org: string,
  project: string | undefined,
  fieldList: readonly string[],
  dataset: ExploreDataset,
  flags: ExploreFlags,
): void {
  // The suggested command drops what fails there: the bucket size of a chart,
  // which needs an aggregate, and cross event queries.
  const { sort, "time-series": _, "cross-query": __, ...rest } = flags;
  const sortField = sort?.replace(/^-/, "") ?? "";
  const aggregate = [...fieldList, sortField].find(isAggregateFieldOrEquation);
  const examples = serverOf(org).plainFields?.[dataset];
  if (!(aggregate && examples)) {
    return;
  }
  const plain = (flags.field ?? []).filter(
    (field) => !isAggregateFieldOrEquation(field),
  );
  const command = appendFlagHints(
    sentry`${EXPLORE_NOUNS[dataset].route} explore ${shellQuote(`${org}/${project ?? ""}`)}`,
    dataset,
    {
      ...rest,
      field: plain.length > 0 ? plain : [...examples],
      ...(sort && !isAggregateFieldOrEquation(sortField) && { sort }),
    },
  );
  throw new ValidationError(
    `${org} computes no aggregates, such as '${aggregate}'. List plain fields instead:\n  ${command}`,
    "field",
  );
}

// ---------------------------------------------------------------------------
// Dataset configuration
// ---------------------------------------------------------------------------

/**
 * Dataset-specific configuration resolved before the main query loop.
 *
 * Centralizes all replay vs. non-replay branching so the main `func` body
 * reads linearly without `dataset === "replays"` checks.
 */
type DatasetConfig = {
  /** The effective sort value for pagination context and API calls. */
  sort: string | undefined;
  /** The API query string (with or without `project:` prefix). */
  query: string | undefined;
  /** Execute the dataset-specific API query. */
  fetch: (params: {
    cursor: string | undefined;
    limit: number;
    timeRange: TimeRange;
  }) => Promise<{
    data: { data: Record<string, unknown>[]; meta?: ExploreData["meta"] };
    nextCursor?: string | undefined;
  }>;
  /**
   * Fetch the chart of the same query: each aggregate over time, split into
   * the top groups of the non-aggregate fields. Absent for replays.
   */
  fetchTimeSeries?: (params: {
    interval: string;
    limit: number | undefined;
    timeRange: TimeRange;
  }) => Promise<Omit<ExploreTimeSeriesData, "org" | "project">>;
};

/**
 * Translate `--environment` values into a query filter term. A single value
 * becomes `environment:foo`; multiple values use the `environment:[a,b]` list
 * syntax so they are ORed rather than ANDed.
 */
function buildEnvironmentQuery(
  environment: string[] | undefined,
): string | undefined {
  if (!environment || environment.length === 0) {
    return;
  }
  if (environment.length === 1) {
    return `environment:${environment[0]}`;
  }
  return `environment:[${environment.join(",")}]`;
}

/**
 * Resolve the shared dataset and filters for tabular and temporal queries.
 *
 * A resolved `projectId` scopes the request through the `project` param;
 * `project:<slug>` is only the fallback because it matches just the projects
 * the requester is a member of (#1317).
 */
function resolveEventsQuery(
  dataset: string,
  query: string | undefined,
  project: string | undefined,
  environment: string[] | undefined,
  projectId: number | undefined,
) {
  const userQuery = sanitizeQuery(query, { allowBoolean: true });
  const scope = [
    project && projectId === undefined ? `project:${project}` : undefined,
    buildEnvironmentQuery(environment),
  ]
    .filter(Boolean)
    .join(" ");
  if (!isEventsDataset(dataset)) {
    throw new ValidationError(
      `The ${datasetDisplayName(dataset)} dataset can't be queried through the Events API.`,
      "dataset",
    );
  }
  // AND binds more tightly than OR, so CLI scope must enclose every user branch.
  return {
    dataset,
    query: scope && userQuery ? `${scope} (${userQuery})` : scope || userQuery,
  };
}

/**
 * Reject flags that `dataset` doesn't take, before the target resolves:
 * `--time-series` on replays, which have no chart, and `--cross-query`
 * outside spans, where the Explore page has no cross event queries. Only the
 * hidden `sentry explore` can pass these.
 */
function validateDatasetFlags(flags: ExploreFlags, dataset: string): void {
  if (flags["time-series"] !== undefined && dataset === "replays") {
    throw new ValidationError(
      "Time series support errors, spans, logs, and metrics. The replays dataset is only available as a table.",
      "dataset",
    );
  }
  if (flags["cross-query"]?.length && dataset !== "spans") {
    throw new ValidationError(
      `--cross-query works with ${sentry`span explore`}: the Explore page has cross event queries only for spans, not ${datasetDisplayName(dataset)}.`,
      "dataset",
    );
  }
}

/**
 * Resolve dataset-specific configuration: sort, query, validation, and fetch.
 *
 * For the `replays` dataset this validates fields, resolves replay-specific
 * sort, and returns a fetch function that calls `listReplays`. For all other
 * datasets it translates `--environment` values into `environment:...` query
 * filter terms, resolves the sort with {@link resolveEventsSort} (which also
 * selects the sort column), scopes the project by ID (falling back to a
 * `project:<slug>` query term), and returns a `queryEvents` fetch.
 */
function resolveDatasetConfig(params: {
  dataset: string;
  fieldList: string[];
  flags: ExploreFlags;
  org: string;
  project: string | undefined;
  projectId: number | undefined;
  environment: string[] | undefined;
}): DatasetConfig {
  const { dataset, fieldList, flags, org, project, projectId, environment } =
    params;
  if (dataset === "replays") {
    const userQuery = sanitizeQuery(flags.query);
    const unsupportedField = fieldList.find(
      (field) => !isSupportedReplayField(field),
    );
    if (unsupportedField) {
      throw new ValidationError(
        `Unsupported replay field "${unsupportedField}". Supported fields include: ${listSupportedReplayFields().slice(0, 12).join(", ")}...`,
        "field",
      );
    }

    const sort = flags.sort ?? DEFAULT_REPLAY_SORT;
    if (!isReplaySortValue(sort)) {
      throw new ValidationError(
        `Invalid replay sort "${sort}". Use a replay sort like ${DEFAULT_REPLAY_SORT} or -count_errors.`,
        "sort",
      );
    }

    return {
      sort,
      query: userQuery,
      fetch: async ({ cursor, limit, timeRange }) => {
        const replayResponse = await listReplays(org, {
          cursor,
          environment,
          fields: getReplayRequestFields(fieldList),
          limit,
          projectSlugs: project ? [project] : undefined,
          query: userQuery,
          sort,
          ...timeRangeToApiParams(timeRange),
        });
        return {
          data: buildReplayExploreResponse(fieldList, replayResponse.data),
          nextCursor: replayResponse.nextCursor,
        };
      },
    };
  }

  // Non-replay datasets: translate --environment into query filter terms
  // since the Discover/Events API expects environment:... in the query string.
  const resolved = resolveEventsQuery(
    dataset,
    flags.query,
    project,
    environment,
    projectId,
  );

  // Every Events dataset honors sort as long as the sort column is selected.
  // A stable sort is what keeps offset-based cursor pagination from
  // duplicating and skipping rows (#1519) and makes --limit a top N (#1477).
  const { fields, sort } = resolveEventsSort({
    fields: fieldList,
    sort: flags.sort ?? null,
  });

  const query = resolved.query;
  const toFieldError = (error: unknown) =>
    toExploreFieldError(error, {
      dataset: datasetDisplayName(resolved.dataset),
      fields,
      userFields: (flags.field ?? []).filter(
        (field) => !flags.metric || !isAggregateFieldOrEquation(field),
      ),
      sort,
      userSort: flags.sort,
    });
  const crossEventQueries = toCrossEventQueries(flags["cross-query"]);
  const aggregates = fieldList.filter(isAggregateFieldOrEquation);
  const groupBy = fieldList.filter(
    (field) => !isAggregateFieldOrEquation(field),
  );
  return {
    sort,
    query,
    fetchTimeSeries: async ({ interval, limit, timeRange }) => ({
      ...(await queryEventsTimeSeries(org, {
        fields: aggregates,
        dataset: resolved.dataset,
        query,
        projectId,
        interval,
        crossEventQueries,
        ...timeRangeToApiParams(timeRange),
        // The table's sort ranks the groups, so they match its first rows.
        ...(groupBy.length > 0 && { groupBy, sort, limit }),
      }).catch((error: unknown): never => {
        throw toFieldError(error);
      })),
      dataset: resolved.dataset,
    }),
    fetch: async ({ cursor, limit, timeRange }) =>
      await queryEvents(org, {
        fields,
        dataset: resolved.dataset,
        query,
        projectId,
        sort,
        limit,
        cursor,
        crossEventQueries,
        ...timeRangeToApiParams(timeRange),
      }).catch((error: unknown): never => {
        throw toFieldError(error);
      }),
  };
}

/** Build the result hint string from pagination state and row count */
function buildResultHint(rowCount: number, nav: string): string | undefined {
  if (rowCount === 0 && nav) {
    return nav;
  }
  if (rowCount > 0) {
    const countText = `Showing ${rowCount} result${rowCount === 1 ? "" : "s"}.`;
    return nav ? `${countText} ${nav}` : countText;
  }
  return;
}

// ---------------------------------------------------------------------------
// Command definition
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Shared command body
// ---------------------------------------------------------------------------

/**
 * The interval of an aggregate query's chart, or `undefined` for no chart.
 * Without `--time-series`, a range too short for a chart leaves it out, since
 * the table still answers; with it, the range error stands.
 */
function exploreChartInterval(
  timeParams: TimeRangeApiParams,
  timeSeries: string | undefined,
): string | undefined {
  if (timeSeries !== undefined) {
    return resolveTimeSeriesInterval(
      timeParams,
      timeSeriesFlagInterval(timeSeries),
    );
  }
  try {
    return resolveTimeSeriesInterval(timeParams);
  } catch (error) {
    if (error instanceof ValidationError) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Run an explore query on `dataset`, for every `<noun> explore` command.
 * Callers run {@link validateDatasetFlags} before resolving the target.
 */
async function* runExplore(
  this: SentryContext,
  flags: ExploreFlags,
  { org, project }: Awaited<OrgOptionalTarget["resolved"]>,
  dataset: ExploreDataset,
) {
  const userSuppliedFields = flags.field && flags.field.length > 0;
  let fieldList = userSuppliedFields
    ? flags.field
    : [...defaultFieldsForDataset(dataset)];
  // SDK callers supply the public string form without Stricli parsing.
  const timeRange =
    typeof flags.period === "string" ? parsePeriod(flags.period) : flags.period;
  const environment = parseReplayEnvironmentFilter(flags.environment);
  // Events queries scope by numeric ID; replays take the slug directly.
  const projectId =
    project && dataset !== "replays"
      ? await resolveLogProjectId(org, project)
      : undefined;
  validatePlainFields(org, project, fieldList, dataset, {
    ...flags,
    period: timeRange,
  });

  // `agg(name)`, or the deprecated `name --agg agg`; sum by default.
  const metric = flags.metric ? parseMetricAggregate(flags.metric) : undefined;
  if (metric?.agg && flags.agg) {
    throw new ValidationError(
      `--agg cannot be used with an aggregation in the metric: write "${flags.agg}(${metric.name})" or "${flags.metric}".`,
      "agg",
    );
  }
  if (flags.agg && !metric) {
    log.warn(
      `--agg aggregates a metric, and no metric was given. It is deprecated: write "${flags.agg}(<metric>)".`,
    );
  }
  const metricAgg = metric?.agg ?? flags.agg ?? DEFAULT_METRIC_AGG;

  // Metric by name: resolve it to a tracemetrics aggregate
  if (metric) {
    // Use the user's --period for metadata discovery so older metrics are found
    const metaParams = timeRangeToApiParams(timeRange);
    const metrics = await withProgress(
      {
        message: `Discovering metric '${metric.name}'...`,
        json: flags.json,
      },
      () =>
        queryMetricsMeta(org, {
          ...metaParams,
          project,
          projectId,
        }),
    );

    const aggField = resolveMetricField(metric.name, metricAgg, metrics);
    // Prepend any user-supplied grouping fields, then the resolved aggregate
    const groupByFields = userSuppliedFields
      ? fieldList.filter((f) => !isAggregateFieldOrEquation(f))
      : [];
    fieldList = [...groupByFields, aggField];
  } else if (dataset === "tracemetrics" && !userSuppliedFields) {
    // Like the metric picker in Sentry's Explore, list the metrics to pick
    // from, by name. The UI then charts the first one; a CLI asks instead.
    const metrics = await withProgress(
      { message: "Listing metrics...", json: flags.json },
      () =>
        queryMetricsMeta(org, {
          ...timeRangeToApiParams(timeRange),
          project,
          projectId,
        }),
    );
    yield new CommandOutput({
      data: metrics
        .map((m) => ({
          "metric.name": m.name,
          "metric.type": m.type,
          "metric.unit": m.unit,
        }))
        .sort((a, b) => a["metric.name"].localeCompare(b["metric.name"])),
      hasMore: false,
      hasPrev: false,
      dataset,
      org,
      project,
      requestedFields: ["metric.name", "metric.type", "metric.unit"],
    });
    return {
      hint: `Query a metric with ${sentry`metric explore ${project ? `${org}/${project}` : `${org}/`} <metric-name>`}`,
    };
  } else if (dataset === "tracemetrics") {
    validateMetricsFields(fieldList);
  }

  // An aggregate query gets the table and its chart, as the Explore page
  // shows; a sample query (no aggregate) gets the table only.
  const aggregating =
    dataset !== "replays" && fieldList.some(isAggregateFieldOrEquation);
  if (flags["time-series"] !== undefined && !aggregating) {
    throw new ValidationError(
      `--time-series sets the bucket size of the chart, which needs an aggregate field to plot, such as -F "count()", next to: ${fieldList.join(", ")}.`,
      "field",
    );
  }

  const config = resolveDatasetConfig({
    dataset,
    fieldList,
    flags,
    org,
    project,
    projectId,
    environment,
  });

  const contextKey = buildPaginationContextKey(
    "explore",
    project ? `${org}/${project}` : org,
    {
      dataset,
      env: environment?.join(","),
      fields: fieldList.join(","),
      q: flags.query,
      crossQ: flags["cross-query"]?.join("\n"),
      sort: config.sort,
      period: serializeTimeRange(timeRange),
    },
  );
  const { cursor, direction } = resolveCursor(
    flags.cursor,
    PAGINATION_KEY,
    contextKey,
  );

  const timeParams = timeRangeToApiParams(timeRange);
  const chartInterval = aggregating
    ? exploreChartInterval(timeParams, flags["time-series"])
    : undefined;
  // An unparseable user --query is a user input mistake, not a CLI bug.
  const toQueryError = (error: unknown): never => {
    throw toSearchQueryError(error, flags.query);
  };
  const [{ data: response, nextCursor }, timeSeries] = await withProgress(
    {
      message: `Querying ${dataset} in ${project ? `${org}/${project}` : org}...`,
      json: flags.json,
    },
    () =>
      Promise.all([
        config
          .fetch({ cursor, limit: flags.limit ?? DEFAULT_LIMIT, timeRange })
          .catch(toQueryError),
        chartInterval === undefined
          ? undefined
          : config
              .fetchTimeSeries?.({
                interval: chartInterval,
                // The chart shows the top groups; a smaller --limit shows fewer.
                limit:
                  flags.limit === undefined
                    ? undefined
                    : Math.min(flags.limit, MAX_TOP_EVENTS),
                timeRange,
              })
              .catch(toQueryError),
      ]),
  );

  advancePaginationState(PAGINATION_KEY, contextKey, direction, nextCursor);
  const hasPrev = hasPreviousPage(PAGINATION_KEY, contextKey);
  const hasMore = !!nextCursor;

  // The metric follows the target as its own argument, which any metric
  // name can be. Hints spell the aggregation the `agg(name)` way, even
  // after --agg.
  const metricArg =
    metric &&
    (metricAgg === DEFAULT_METRIC_AGG
      ? metric.name
      : `${metricAgg}(${metric.name})`);
  const baseTarget =
    (project ? `${org}/${project}` : `${org}/`) +
    (metricArg ? ` ${shellQuote(metricArg)}` : "");
  const { route } = EXPLORE_NOUNS[dataset];
  const hintFlags = { ...flags, period: timeRange };
  const nav = paginationHint({
    hasPrev,
    hasMore,
    prevHint: appendFlagHints(
      sentry`${route} explore ${baseTarget} -c prev`,
      dataset,
      hintFlags,
    ),
    nextHint: appendFlagHints(
      sentry`${route} explore ${baseTarget} -c next`,
      dataset,
      hintFlags,
    ),
  });

  const hint = buildResultHint(response.data.length, nav);

  const table: ExploreData = {
    data: response.data,
    meta: response.meta,
    hasMore,
    hasPrev,
    nextCursor,
    dataset,
    org,
    project,
    requestedFields: fieldList,
  };
  yield new CommandOutput<ExploreData | ExploreTableAndChartData>(
    timeSeries ? { table, timeSeries: { ...timeSeries, org, project } } : table,
  );
  return { hint };
}

// ---------------------------------------------------------------------------
// Command definitions
// ---------------------------------------------------------------------------

/** Aggregation of a metric given without one, such as `llm.token_usage`. */
const DEFAULT_METRIC_AGG = "sum";

/** How the `<noun> explore` command of one dataset differs from the others. */
type ExploreNoun = {
  /** Route the command lives under, such as `span` for `sentry span explore`. */
  readonly route: "event" | "span" | "log" | "metric" | "replay";
  readonly brief: string;
  /** First paragraph of the help. */
  readonly intro: string;
  readonly examples: readonly { description: string; run: string }[];
};

/** The `<noun> explore` command of each dataset. */
const EXPLORE_NOUNS: Readonly<Record<ExploreDataset, ExploreNoun>> = {
  errors: {
    route: "event",
    brief: "Query aggregate error data",
    intro: "Query aggregate data of error events.",
    examples: [
      {
        description: "Top errors in the last 24 hours, scoped to a project",
        run: "event explore my-org/cli",
      },
      {
        description: "All projects in an organization",
        run: "event explore my-org/",
      },
      {
        description: "Bare project slug (searches across organizations)",
        run: "event explore cli",
      },
      {
        description: "Auto-detect the project from DSN/config",
        run: "event explore",
      },
      {
        description: "Errors with user impact for a specific UTC window",
        run: 'event explore my-org/cli -F title -F "count()" -F "count_unique(user)" --period "2024-01-15T00:00:00Z..2024-01-16T00:00:00Z"',
      },
      {
        description: "Filter by error type (combined with the project filter)",
        run: 'event explore my-org/cli -F title -F "count()" -q "error.type:TypeError" --period 1h',
      },
      {
        description: "Hourly errors for the 9 releases with the most errors",
        run: 'event explore my-org/cli -F release -F "count()" --time-series 1h --period 24h',
      },
      {
        description:
          "Events and users of one error issue over 14 days, as on its issue page (error issues only)",
        run: 'event explore my-org/cli -q "issue:CLI-1A" -F "count()" -F "count_unique(user)" --period 14d --time-series 4h',
      },
      {
        description:
          "Top errors, charted in 15-minute buckets over the last hour",
        run: "event explore my-org/cli --time-series 15m --period 1h",
      },
      {
        description: "Pipe JSON to jq",
        run: "event explore my-org/cli -F title -F \"count()\" --json | jq '.table.data[:5]'",
      },
      {
        description: "List errors that Sentry Local captured, with no login",
        run: "event explore @local/web -F id -F title -F timestamp",
      },
    ],
  },
  spans: {
    route: "span",
    brief: "Query aggregate span data",
    intro: "Query aggregate span data, as on the Explore page.",
    examples: [
      {
        description: "Span operation latency",
        run: 'span explore my-org/cli -F span.op -F "p50(span.duration)" -F "p95(span.duration)" --period 1h',
      },
      {
        description: "Top spans by count",
        run: 'span explore my-org/cli -F span.op -F "count()" --sort "-count()"',
      },
      {
        description: "The slowest span samples (no aggregate, so no chart)",
        run: "span explore my-org/cli -F span.op -F span.description -F span.duration --sort -span.duration -n 10",
      },
      {
        description: "Combine span filters while keeping the project scope",
        run: 'span explore my-org/cli -F "count()" -q "span.op:http.client OR span.status:internal_error"',
      },
      {
        description: "Transactions by count",
        run: 'span explore my-org/cli -F transaction -F "count()" -q is_transaction:true',
      },
      {
        description: "Slow endpoints whose traces also logged an error",
        run: 'span explore my-org/cli -F transaction -F "p95(span.duration)" -q is_transaction:true --cross-query logs:severity:error',
      },
      {
        description: "Most used agent tools, with their failure rates",
        run: 'span explore my-org/my-agent -F gen_ai.tool.name -F "count()" -F "failure_rate()" -q "gen_ai.operation.type:tool" --sort "-count()" --period 7d',
      },
      {
        description: "Agent tools ranked by failed calls, not failure rate",
        run: 'span explore my-org/my-agent -F gen_ai.tool.name -F "count()" -F "failure_rate()" -F "equation|failure_rate() * count()" -q "gen_ai.operation.type:tool" --sort "-equation|failure_rate() * count()" --period 7d',
      },
      {
        description: "Agent model calls, tokens, and cost in USD by model",
        run: 'span explore my-org/my-agent -F gen_ai.request.model -F "count()" -F "sum(gen_ai.usage.total_tokens)" -F "sum(gen_ai.cost.total_tokens)" -q "gen_ai.operation.type:ai_client" --sort "-sum(gen_ai.cost.total_tokens)" --period 7d',
      },
      {
        description:
          "Agent runs, conversations, p95 latency, and failure rate by agent",
        run: 'span explore my-org/my-agent -F gen_ai.agent.name -F "count()" -F "count_unique(gen_ai.conversation.id)" -F "p95(span.duration)" -F "failure_rate()" -q "gen_ai.operation.type:agent" --sort "-count()" --period 7d',
      },
      {
        description: "Daily calls to one agent tool",
        run: 'span explore my-org/my-agent -F "count()" -q "gen_ai.operation.type:tool gen_ai.tool.name:search_issues" --time-series 1d --period 7d',
      },
      {
        description: "p95 latency over time for the 3 slowest span operations",
        run: 'span explore my-org/cli -F span.op -F "p95(span.duration)" --sort "-p95(span.duration)" -n 3 --time-series',
      },
      {
        description:
          "Latency over time with automatic bucket duration, as JSON",
        run: 'span explore my-org/cli -F "p95(span.duration)" --time-series --period 24h --json',
      },
    ],
  },
  logs: {
    route: "log",
    brief: "Query aggregate log data",
    intro: "Query aggregate log data, as on the Explore page.",
    examples: [
      {
        description: "Log severity counts in the last hour",
        run: 'log explore my-org/cli -F severity -F "count()" --period 1h',
      },
      {
        description: "Error logs in 15-minute buckets over the last 6 hours",
        run: 'log explore my-org/cli -F "count()" -q severity:error --time-series 15m --period 6h',
      },
    ],
  },
  tracemetrics: {
    route: "metric",
    brief: "Query aggregate metric data",
    intro:
      "Query aggregate metric data, as on the Explore page. Name the metric after the target, " +
      "as <org>/<metric>, <org>/<project>/<metric>, or <target> <metric>: the CLI looks up its type and unit. " +
      "A bare word is the metric name, with the org and project auto-detected. " +
      "A name without a dot, such as button_click, goes after a separate target: my-org/ button_click. " +
      "Pick the aggregation as agg(name), such as p95(llm.token_usage); a bare name sums. " +
      "Without a metric, it lists the metrics to pick from. " +
      "Or pass aggregates in the raw tracemetrics format, aggregation(value,metric_name,metric_type,unit), with a plain target.",
    examples: [
      {
        description: "List the metrics to pick from",
        run: "metric explore my-org/ --period 7d",
      },
      {
        description:
          "Sum a custom metric (e.g., LLM token usage) across an organization",
        run: "metric explore my-org/llm.token_usage --period 7d",
      },
      {
        description: "Break a metric down by a tag column",
        run: "metric explore my-org/seer/llm.token_usage -F gen_ai.request.model --period 7d",
      },
      {
        description: "Use a different metric aggregation (default is sum)",
        run: "metric explore my-org/ 'avg(cache.hit_rate)'",
      },
      {
        description: "A metric over time using its discovered type and unit",
        run: "metric explore my-org/cli 'avg(cache.hit_rate)' -b -t 1h",
      },
      {
        description: "A metric whose name has no dot, after the target",
        run: "metric explore my-org/ button_click --period 24h",
      },
      {
        description: "Use the raw tracemetrics format",
        run: 'metric explore my-org/ -F "sum(value,llm.token_usage,distribution,none)" --period 7d',
      },
      {
        description: "Count a metric only for a matching release",
        run: "metric explore my-org/ -F 'count_if(`release:example`,value,request_duration,distribution,none)'",
      },
    ],
  },
  replays: {
    route: "replay",
    brief: "Query replays by their fields",
    intro:
      "Query Session Replays in a table of the fields you pick, such as activity, duration, and error counts.",
    examples: [
      {
        description: "Filter replays by activity level",
        run: "replay explore my-org/cli -F activity -F duration -F count_errors --period 7d",
      },
    ],
  },
};

const TIME_SERIES_HELP =
  "With an aggregate field, results show a chart above the table, as the Explore page does: " +
  "each aggregate over time, one chart per series on graphics-capable terminals, with table fallback. " +
  `A non-aggregate --field splits each aggregate into its top groups (${EXPLORE_TOP_EVENTS} by default, up to ${MAX_TOP_EVENTS} with --limit, ranked like the table), ` +
  'plus an "Other" series for the rest. ' +
  "The chart picks its bucket size from --period; pass one such as --time-series 15m (-b 15m) to set it. " +
  "This is a single historical query, not a live stream. " +
  "Without an aggregate, results are a table of samples.\n\n";

/** The help text of the `<noun> explore` command of `dataset`. */
function exploreDescription(dataset: ExploreDataset): string {
  const events = dataset !== "replays";
  return (
    `${EXPLORE_NOUNS[dataset].intro}\n\n` +
    (events
      ? "Supports arbitrary fields including columns, aggregates, and equations.\n\n" +
        TIME_SERIES_HELP +
        "Queries support AND, OR, and parentheses. Project and environment scope apply to the entire query.\n\n"
      : "") +
    "A <org>/<project> target scopes the query to that project. " +
    targetPatternExplanation()
  );
}

const TARGET_POSITIONAL = {
  kind: "tuple" as const,
  parameters: [
    {
      placeholder: "target",
      brief: ORG_ALL_TARGET_BRIEF,
      parse: orgOptionalTarget,
      optional: true as const,
    },
  ],
};

/**
 * `--metric` and the deprecated, hidden `--agg`. `metric explore` takes the
 * metric as its positional and keeps `--metric` hidden, so scripts that pass
 * it still run.
 */
function metricFlags(hidden: boolean) {
  return {
    metric: {
      kind: "parsed",
      parse: parseText,
      brief:
        "Metric to query: name or agg(name), e.g. p95(llm.token_usage); sums by default",
      optional: true,
      hidden,
    },
    // Deprecated: kept for scripts written before the metric took agg(name).
    agg: {
      kind: "parsed",
      parse: choiceParser([...VALID_AGGS]),
      brief: "Aggregation for the metric (same as 'agg(name)')",
      optional: true,
      hidden: true as const,
    },
  } as const;
}

/**
 * The datasets a cross event query may search, as `--cross-query` prefixes
 * them, each with the `events` param that Sentry reads it from
 * (`spanQuery`, `logQuery`, `metricQuery`).
 */
const CROSS_QUERY_DATASETS = ["spans", "logs", "metrics"] as const;

type CrossQueryDataset = (typeof CROSS_QUERY_DATASETS)[number];

/**
 * Split a `--cross-query` value at its first colon into the dataset and the
 * query, which may hold colons of its own (`logs:severity:error`).
 *
 * @throws {ValidationError} When the dataset is unknown or the query empty
 */
function parseCrossQuery(value: string): {
  dataset: CrossQueryDataset;
  query: string;
} {
  const colon = value.indexOf(":");
  const dataset = colon === -1 ? value : value.slice(0, colon);
  const query = colon === -1 ? "" : value.slice(colon + 1).trim();
  const known = CROSS_QUERY_DATASETS.find((name) => name === dataset.trim());
  if (!known) {
    throw new ValidationError(
      `Unknown dataset '${dataset}' in --cross-query '${value}'. ` +
        `Start it with ${CROSS_QUERY_DATASETS.map((name) => `${name}:`).join(", ")} such as --cross-query logs:severity:error.`,
      "cross-query",
    );
  }
  if (!query) {
    throw new ValidationError(
      `--cross-query '${value}' has no query after '${known}:'.`,
      "cross-query",
    );
  }
  return { dataset: known, query };
}

/** The `--cross-query` values, grouped by dataset; `undefined` for none. */
function toCrossEventQueries(
  values: readonly string[] | undefined,
): CrossEventQueries | undefined {
  if (!values?.length) {
    return;
  }
  const queries: Record<CrossQueryDataset, string[]> = {
    spans: [],
    logs: [],
    metrics: [],
  };
  for (const value of values) {
    // SDK callers pass values without Stricli parsing
    const { dataset, query } = parseCrossQuery(value);
    queries[dataset].push(query);
  }
  return queries;
}

const CROSS_QUERY_FLAG = {
  kind: "parsed",
  parse: textParser((value: string) => {
    parseCrossQuery(value);
    return value;
  }),
  placeholder: "dataset:query",
  brief:
    "Only results from traces that also have a span, log, or metric matching this query: spans:<query>, logs:<query>, or metrics:<query> (repeatable)",
  variadic: true,
  optional: true,
} as const;

/**
 * The flags of the `<noun> explore` command of `dataset`, or of the hidden
 * `sentry explore` (`undefined`), which takes them all plus `--dataset`.
 */
function exploreParameters(dataset: ExploreDataset | undefined) {
  const completion = (base: DatasetCompletion): DatasetCompletion =>
    dataset ? { datasets: base.datasets, default: dataset } : base;
  const metrics = dataset === undefined || dataset === "tracemetrics";
  const timeSeries = dataset !== "replays";
  const crossQueries = dataset === undefined || dataset === "spans";
  return {
    positional: TARGET_POSITIONAL,
    flags: {
      field: {
        kind: "parsed",
        parse: fieldOrAggregateParser(completion(FIELD_COMPLETION)),
        brief:
          'API field or aggregate (repeatable). E.g., title, "count()", "p50(span.duration)"',
        variadic: true,
        optional: true,
      },
      ...(metrics && metricFlags(dataset !== undefined)),
      ...(dataset === undefined && {
        dataset: {
          kind: "parsed",
          parse: choiceParser(DATASETS.names, DATASETS.parse),
          brief: `Dataset to query (${DATASETS.names.join(", ")}; transaction(s) routes to spans)`,
          default: DEFAULT_DATASET,
        },
      }),
      query: {
        kind: "parsed",
        parse: parseText,
        brief: "Search query (Sentry search syntax)",
        optional: true,
      },
      sort: {
        kind: "parsed",
        parse: fieldOrAggregateParser(completion(SORT_COMPLETION)),
        brief: 'Sort field (prefix with - for desc, e.g., "-count()")',
        optional: true,
      },
      environment: {
        kind: "parsed",
        parse: parseEnvironmentList,
        brief: "Environment filter (repeatable, comma-separated)",
        variadic: true,
        optional: true,
      },
      limit: {
        kind: "parsed",
        parse: textParser(parseLimit),
        placeholder: "number",
        brief: timeSeries
          ? `Number of table rows (1-${LIST_MAX_LIMIT}, default: ${DEFAULT_LIMIT}); the chart shows up to ${MAX_TOP_EVENTS} groups (default: ${EXPLORE_TOP_EVENTS})`
          : `Number of table rows (1-${LIST_MAX_LIMIT}, default: ${DEFAULT_LIMIT})`,
        optional: true,
      },
      ...(timeSeries && {
        "time-series": {
          ...TIME_SERIES_FLAG,
          brief: "Chart bucket size (default: auto, e.g., 15m)",
        },
      }),
      ...(crossQueries && { "cross-query": CROSS_QUERY_FLAG }),
      period: {
        kind: "parsed" as const,
        parse: parsePeriod,
        brief: PERIOD_BRIEF,
        default: DEFAULT_PERIOD,
      },
    },
    aliases: {
      ...PERIOD_ALIASES,
      e: "environment",
      F: "field",
      ...(metrics && { m: "metric" }),
      ...(dataset === undefined && { d: "dataset" }),
      q: "query",
      s: "sort",
      n: "limit",
      ...(timeSeries && TIME_SERIES_ALIASES),
    },
  };
}

const EXPLORE_OUTPUT = {
  human: formatExploreHuman,
  jsonTransform: jsonTransformExplore,
};

/** The help of the `<noun> explore` command of `dataset`. */
function exploreDocs(dataset: ExploreDataset) {
  const noun = EXPLORE_NOUNS[dataset];
  return {
    brief: noun.brief,
    fullDescription: exploreDescription(dataset),
    examples: noun.examples,
  };
}

/**
 * `sentry metric explore`, which takes the metric as its positional
 * (`[<org>/[<project>/]]<metric>`, see `metric/arguments.ts`).
 */
export function buildMetricExploreCommand() {
  const dataset = "tracemetrics";
  return buildListCommand("metric explore", {
    docs: exploreDocs(dataset),
    output: EXPLORE_OUTPUT,
    parameters: { ...exploreParameters(dataset), positional: metricArguments },
    async *func(
      this: SentryContext,
      flags: ExploreFlags,
      args: MetricArguments,
    ) {
      validateDatasetFlags(flags, dataset);
      const { metric, ...resolved } = await resolveMetricArguments(
        args,
        flags,
        this.cwd,
      );
      return yield* runExplore.call(
        this,
        { ...flags, ...(metric && { metric }) },
        resolved,
        dataset,
      );
    },
  });
}

/** Build the `<noun> explore` command that queries `dataset`. */
export function buildExploreCommand(
  dataset: Exclude<ExploreDataset, "tracemetrics">,
) {
  const noun = EXPLORE_NOUNS[dataset];
  // Named for the command itself, not its group: a bare project slug such as
  // `view` must not be taken for a sibling subcommand (`sentry span view`).
  return buildListCommand(`${noun.route} explore`, {
    // Sentry Local captures no replays.
    ...(dataset !== "replays" && { supportsLocal: true as const }),
    docs: exploreDocs(dataset),
    output: EXPLORE_OUTPUT,
    parameters: exploreParameters(dataset),
    async *func(
      this: SentryContext,
      flags: ExploreFlags,
      target: OrgOptionalTarget,
    ) {
      validateDatasetFlags(flags, dataset);
      const resolved = await target.resolved;
      return yield* runExplore.call(this, flags, resolved, dataset);
    },
  });
}

type ExploreAliasFlags = ExploreFlags & { readonly dataset: string };

/**
 * The `<noun> explore` dataset and flags for `sentry explore` flags, and the
 * command to name in the warning. `--metric` picks metrics. The legacy
 * `transaction(s)` dataset becomes spans filtered by `is_transaction:true`,
 * with the transaction fields by default.
 */
function translateExploreFlags(flags: ExploreAliasFlags): {
  dataset: ExploreDataset;
  flags: ExploreFlags;
  command: string;
} {
  const { dataset: requested, ...rest } = flags;
  // SDK callers pass the dataset without Stricli parsing.
  const parsed = flags.metric ? "tracemetrics" : DATASETS.parse(requested);
  if (!LEGACY_TRANSACTION_DATASETS.has(parsed)) {
    const dataset = parsed as ExploreDataset;
    return {
      dataset,
      flags: rest,
      command: sentry`${EXPLORE_NOUNS[dataset].route} explore`,
    };
  }
  const userQuery = rest.query?.trim();
  const query =
    !userQuery || userQuery === IS_TRANSACTION_FILTER
      ? IS_TRANSACTION_FILTER
      : `${IS_TRANSACTION_FILTER} (${userQuery})`;
  const defaultFields = !rest.field?.length;
  return {
    dataset: "spans",
    flags: {
      ...rest,
      query,
      ...(defaultFields && { field: [...DEFAULT_TRANSACTION_FIELDS] }),
    },
    command: sentry`span explore -q ${IS_TRANSACTION_FILTER}`,
  };
}

/**
 * `sentry explore`, from before each dataset got its own `<noun> explore`
 * command. It runs the command for `--dataset` with a warning that names it.
 */
export const exploreCommand = buildListCommand("explore", {
  supportsLocal: true,
  docs: {
    brief: "Query aggregate event data (moved to <noun> explore)",
    fullDescription:
      "Moved: each dataset has its own command, sentry event explore (errors), sentry span explore, " +
      "sentry log explore, sentry metric explore, and sentry replay explore. " +
      "This command runs the one for --dataset (metric explore with --metric) and warns.",
  },
  output: EXPLORE_OUTPUT,
  parameters: exploreParameters(undefined),
  async *func(
    this: SentryContext,
    flags: ExploreAliasFlags,
    target: OrgOptionalTarget,
  ) {
    const translated = translateExploreFlags(flags);
    log.warn(`${sentry`explore`} is now ${translated.command}. Running it.`);
    validateDatasetFlags(translated.flags, translated.dataset);
    const resolved = await target.resolved;
    return yield* runExplore.call(
      this,
      translated.flags,
      resolved,
      translated.dataset,
    );
  },
});
