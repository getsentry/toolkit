/**
 * Dashboard API functions
 *
 * CRUD operations for Sentry dashboards, plus widget data
 * query functions for rendering dashboard widgets with actual data.
 */

import {
  createOrganizationDashboard,
  getOrganizationDashboard,
  listOrganizationDashboardRevisions,
  listOrganizationDashboards,
  type ListOrganizationEventsTimeseriesData,
  listOrganizationEvents,
  listOrganizationEventsTimeseries,
  restoreOrganizationDashboardRevision,
  updateOrganizationDashboard,
} from "@sentry/api";
import {
  type DashboardDroppedEventsDataset,
  dashboardDroppedEventsDatasets,
  type DroppedEventsSummary,
  summarizeDroppedEvents,
} from "@sentry/toolkit-core/dropped-events";
import { resolveEventsSort } from "@sentry/toolkit-core/events-sort";
import { statsPeriodToSeconds } from "@sentry/toolkit-core/stats-period";

import { array } from "valibot";

import {
  type DashboardDetail,
  DashboardDetailSchema,
  type DashboardListItem,
  type DashboardRevision,
  DashboardRevisionSchema,
  type DashboardWidget,
  type ErrorResult,
  EventsTableResponseSchema,
  type EventsTimeseriesResponse,
  EventsTimeseriesResponseSchema,
  type EventsTimeseriesSeries,
  mapWidgetTypeToDataset,
  type ScalarResult,
  TABLE_DISPLAY_TYPES,
  type TableResult,
  type TextResult,
  TIMESERIES_DISPLAY_TYPES,
  type TimeseriesIngestion,
  type TimeseriesResult,
  type TransformedTimeseriesResult,
  type WidgetDataResult,
} from "../../types/dashboard.js";
import type { EventsDataset } from "../datasets.js";
import { reportCliError } from "../error-reporting.js";
import { ApiError, stringifyUnknown, ValidationError } from "../errors.js";
import { mapBounded } from "../fan-out.js";
import { logger } from "../logger.js";

import { getSdkClientConfig } from "../sentry-sdk-client.js";

import {
  getOrgSdkConfig,
  ORG_FANOUT_CONCURRENCY,
  type PaginatedResponse,
  unwrapPaginatedResult,
  unwrapResult,
  unwrapValidatedResult,
  validateResponse,
} from "./infrastructure.js";
import { getDroppedEvents } from "./dropped-events.js";
import { getOrganization } from "./organizations.js";
import { omitUndefined } from "../omit-undefined.js";

/**
 * List dashboards in an organization with cursor-based pagination.
 *
 * Returns both the dashboard list items and pagination metadata so callers
 * can iterate through pages. Use `cursor` to resume from a previous page.
 *
 * @param orgSlug - Organization slug
 * @param options - Pagination parameters (perPage, cursor)
 * @returns Paginated response with dashboard list items and optional next cursor
 */
export async function listDashboardsPaginated(
  orgSlug: string,
  options: { perPage?: number | undefined; cursor?: string | undefined } = {},
): Promise<PaginatedResponse<DashboardListItem[]>> {
  const config = getOrgSdkConfig();

  const result = await listOrganizationDashboards({
    ...config,
    path: { organization_id_or_slug: orgSlug },
    query: omitUndefined({ per_page: options.perPage, cursor: options.cursor }),
  });

  return unwrapPaginatedResult<DashboardListItem[]>(
    result,
    "Failed to list dashboards",
  );
}

/**
 * Get a dashboard by ID.
 *
 * @param orgSlug - Organization slug
 * @param dashboardId - Dashboard ID
 * @returns Full dashboard detail with widgets
 */
export async function getDashboard(
  orgSlug: string,
  dashboardId: string,
): Promise<DashboardDetail> {
  const config = getOrgSdkConfig();

  const result = await getOrganizationDashboard({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      dashboard_id: dashboardId as unknown as number,
    },
  });

  return unwrapResult<DashboardDetail>(
    result,
    `Failed to get dashboard '${dashboardId}'`,
  );
}

/**
 * Create a new dashboard.
 *
 * @param orgSlug - Organization slug
 * @param body - Dashboard creation body (title, optional widgets)
 * @returns Created dashboard detail
 */
export async function createDashboard(
  orgSlug: string,
  body: {
    title: string;
    widgets?: DashboardWidget[];
    projects?: number[] | undefined;
  },
): Promise<DashboardDetail> {
  const config = getOrgSdkConfig();

  const result = await createOrganizationDashboard({
    ...config,
    path: { organization_id_or_slug: orgSlug },
    body: body as unknown as Parameters<
      typeof createOrganizationDashboard
    >[0]["body"],
  });

  return unwrapResult<DashboardDetail>(result, "Failed to create dashboard");
}

/**
 * Update a dashboard (full PUT — replaces all widgets).
 * Always GET first, modify, then PUT the full widget list.
 *
 * @param orgSlug - Organization slug
 * @param dashboardId - Dashboard ID
 * @param body - Dashboard update body (title, widgets)
 * @returns Updated dashboard detail
 */
export async function updateDashboard(
  orgSlug: string,
  dashboardId: string,
  body: {
    title: string;
    widgets: DashboardWidget[];
    projects?: number[] | undefined;
    environment?: string[] | undefined;
    period?: string | null | undefined;
  },
): Promise<DashboardDetail> {
  const config = getOrgSdkConfig();

  const result = await updateOrganizationDashboard({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      dashboard_id: dashboardId as unknown as number,
    },
    body: body as unknown as NonNullable<
      Parameters<typeof updateOrganizationDashboard>[0]["body"]
    >,
  });

  return unwrapResult<DashboardDetail>(
    result,
    `Failed to update dashboard '${dashboardId}'`,
  );
}

// ---------------------------------------------------------------------------
// Revision history
// ---------------------------------------------------------------------------

/**
 * List revisions for a dashboard with cursor-based pagination.
 *
 * @param orgSlug - Organization slug
 * @param dashboardId - Dashboard ID
 * @param options - Pagination parameters (perPage, cursor)
 * @returns Paginated response with dashboard revisions
 */
export async function listDashboardRevisionsPaginated(
  orgSlug: string,
  dashboardId: string,
  options: { perPage?: number | undefined; cursor?: string | undefined } = {},
): Promise<PaginatedResponse<DashboardRevision[]>> {
  const config = getOrgSdkConfig();
  const result = await listOrganizationDashboardRevisions({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      dashboard_id: dashboardId as unknown as number,
    },
    query: omitUndefined({ per_page: options.perPage, cursor: options.cursor }),
  });
  const { response, ...page } = unwrapPaginatedResult<unknown>(
    result,
    `Failed to list revisions for dashboard '${dashboardId}'`,
  );
  const data = validateResponse(
    array(DashboardRevisionSchema),
    page.data,
    `/organizations/${orgSlug}/dashboards/${dashboardId}/revisions/`,
    response?.status ?? 0,
  );
  return { ...page, data };
}

/**
 * Restore a dashboard to a specific revision.
 *
 * @param orgSlug - Organization slug
 * @param dashboardId - Dashboard ID
 * @param revisionId - Revision ID to restore
 * @returns The restored dashboard detail
 */
export async function restoreDashboardRevision(
  orgSlug: string,
  dashboardId: string,
  revisionId: string,
): Promise<DashboardDetail> {
  const config = getOrgSdkConfig();
  const result = await restoreOrganizationDashboardRevision({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      dashboard_id: dashboardId as unknown as number,
      revision_id: revisionId as unknown as number,
    },
  });
  return unwrapValidatedResult(
    result,
    `Failed to restore revision '${revisionId}' of dashboard '${dashboardId}'`,
    DashboardDetailSchema,
    `/organizations/${orgSlug}/dashboards/${dashboardId}/revisions/${revisionId}/restore/`,
  );
}

// ---------------------------------------------------------------------------
// Widget data queries
// ---------------------------------------------------------------------------

/** Options for querying widget data */
type WidgetQueryOptions = {
  interval?: string | undefined;
  /** Override the dashboard's time period (e.g., "24h", "7d") */
  period?: string;
  /** Absolute start datetime (ISO-8601). Mutually exclusive with period. */
  start?: string | undefined;
  /** Absolute end datetime (ISO-8601). Mutually exclusive with period. */
  end?: string | undefined;
  /** Pre-computed total seconds for interval computation (for absolute ranges). */
  periodSeconds?: number | undefined;
  /** Filter by environment(s) — from dashboard.environment */
  environment?: string[] | undefined;
  /** Filter by project ID(s) — from dashboard.projects */
  project?: number[] | undefined;
};

// ---------------------------------------------------------------------------
// Optimal interval computation
// ---------------------------------------------------------------------------

/** Sentry dashboard grid columns (must match formatter GRID_COLS). */
const GRID_COLS = 6;

/** Overhead subtracted from widget column width to get chart area. */
const CHART_WIDTH_OVERHEAD = 12;

/** Minimum terminal width — mirrors formatter MIN_TERM_WIDTH. */
const MIN_TERM_WIDTH = 80;

/** Fallback terminal width for non-TTY — mirrors formatter DEFAULT_TERM_WIDTH. */
const DEFAULT_TERM_WIDTH = 100;

/** Parse a Sentry period string (e.g., "24h", "7d") into seconds. */
export const periodToSeconds = statsPeriodToSeconds;

/**
 * Valid Sentry API interval values, ascending.
 * The API accepts these specific bucket sizes for events-timeseries.
 */
const VALID_INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "12h", "1d"];

/**
 * Compute the optimal API interval for a timeseries widget.
 *
 * Derives the ideal bucket size from the time period and estimated chart
 * width in terminal columns. Picks the largest valid Sentry interval that
 * produces at least `chartWidth` data points, ensuring barWidth stays at 1.
 */
export function computeOptimalInterval(
  statsPeriod: string | undefined,
  widget: DashboardWidget,
  periodSeconds?: number,
): string | undefined {
  if (widget.interval) {
    return widget.interval;
  }
  const totalSeconds =
    periodSeconds ?? (statsPeriod ? periodToSeconds(statsPeriod) : undefined);
  if (!totalSeconds) {
    return widget.interval;
  }

  // Estimate chart width from widget layout and terminal size.
  // Use DEFAULT_TERM_WIDTH as fallback for non-TTY (matches formatter).
  const termWidth = Math.max(
    MIN_TERM_WIDTH,
    process.stdout.columns || DEFAULT_TERM_WIDTH,
  );
  const layoutW = widget.layout?.w ?? GRID_COLS;
  const chartWidth =
    Math.floor((layoutW / GRID_COLS) * termWidth) - CHART_WIDTH_OVERHEAD;

  if (chartWidth <= 0) {
    return widget.interval;
  }

  // Ideal seconds per bucket: period / chartWidth
  const idealSeconds = totalSeconds / chartWidth;

  // Pick the largest valid interval <= idealSeconds (so we get enough points)
  let best: string | undefined;
  for (const iv of VALID_INTERVALS) {
    const ivSeconds = periodToSeconds(iv);
    if (ivSeconds && ivSeconds <= idealSeconds) {
      best = iv;
    }
  }

  return best ?? VALID_INTERVALS[0];
}

/** Legend label for the catch-all series of a grouped query. */
const OTHER_LABEL = "Other";

/**
 * Build a human-readable label for one events-timeseries series.
 *
 * Mirrors the Sentry UI legend: the "Other" bucket is labelled as such,
 * grouped series are labelled by their group-by values joined with ",",
 * and ungrouped series are labelled by their `yAxis`. When a grouped
 * query has several y-axes the axis is appended so labels stay unique.
 *
 * A real group whose value is "Other" is labelled "Other ()" (as
 * events-stats did) so it never collides with the catch-all series, which
 * the renderers pin last and exclude from scaling by label.
 */
function timeseriesLabel(
  series: EventsTimeseriesSeries,
  multipleAxes: boolean,
): string {
  if (series.meta.isOther) {
    return multipleAxes ? `${OTHER_LABEL} ${series.yAxis}` : OTHER_LABEL;
  }
  if (series.groupBy && series.groupBy.length > 0) {
    const joined = series.groupBy
      .map(({ value }) => {
        if (value === null || value === undefined) {
          return "(no value)";
        }
        if (typeof value === "string") {
          return value;
        }
        if (typeof value === "number" || typeof value === "boolean") {
          return String(value);
        }
        return JSON.stringify(value);
      })
      .join(",");
    const group = joined === OTHER_LABEL ? `${OTHER_LABEL} ()` : joined;
    return multipleAxes ? `${group} ${series.yAxis}` : group;
  }
  return series.yAxis;
}

/**
 * Read an aggregate value as a number, or null when nothing was measured.
 *
 * Empty buckets and aggregates over no data arrive as null, and string-typed
 * aggregates on the errors dataset arrive as strings (empty when no event
 * carries the field). Null, missing, empty, and non-numeric values all become
 * null so they stay distinct from a measured zero.
 */
function measuredValue(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Sort key for a series: explicit order first, "Other" after everything. */
function seriesSortKey(series: EventsTimeseriesSeries): number {
  if (series.meta.isOther) {
    return Number.MAX_SAFE_INTEGER;
  }
  return series.meta.order ?? 0;
}

/**
 * Normalize the ingestion status attached to an events-timeseries response.
 *
 * `completeThrough` arrives in epoch milliseconds and is converted to seconds
 * to match the bucket timestamps in the result.
 */
function parseIngestion(
  ingestion: NonNullable<EventsTimeseriesResponse["meta"]>["ingestion"],
): TimeseriesIngestion | undefined {
  if (!ingestion) {
    return;
  }
  const result: TimeseriesIngestion = { status: ingestion.status };
  if (ingestion.delaySeconds !== undefined) {
    result.delaySeconds = ingestion.delaySeconds;
  }
  if (ingestion.completeThrough !== undefined) {
    result.completeThrough = Math.floor(ingestion.completeThrough / 1000);
  }
  return result;
}

/** Keep whichever ingestion status reports the larger delay. */
function slowerIngestion(
  a: TimeseriesIngestion | undefined,
  b: TimeseriesIngestion | undefined,
): TimeseriesIngestion | undefined {
  if (!a || !b) {
    return a ?? b;
  }
  return (b.delaySeconds ?? 0) > (a.delaySeconds ?? 0) ? b : a;
}

/**
 * Parse an events-timeseries response into a normalized timeseries result.
 *
 * The response is `{ timeSeries: [...] }` with one entry per y-axis (and per
 * group when `topEvents` is set). Timestamps are converted from epoch
 * milliseconds to seconds, string buckets become numbers, and buckets without
 * a measurement stay null. Buckets Sentry marks `incomplete` keep that flag,
 * and the response's ingestion status is carried along.
 *
 * @param response - Validated events-timeseries response
 * @param yAxis - The aggregate function name(s) that were requested
 */
function parseEventsTimeseriesResponse(
  response: EventsTimeseriesResponse,
  yAxis: string[],
): TimeseriesResult {
  const multipleAxes = yAxis.length > 1;
  // Keep the API order; the "Other" bucket has no order and renders last.
  const ordered = [...response.timeSeries].sort(
    (a, b) => seriesSortKey(a) - seriesSortKey(b),
  );

  const result: TimeseriesResult = {
    type: "timeseries",
    series: ordered.map((s) => ({
      label: timeseriesLabel(s, multipleAxes),
      values: s.values.map(({ timestamp, value, incomplete }) => ({
        timestamp: Math.floor(timestamp / 1000),
        value: measuredValue(value),
        ...(incomplete ? { incomplete: true } : {}),
      })),
      unit: s.meta.valueUnit ?? null,
    })),
  };
  const ingestion = parseIngestion(response.meta?.ingestion);
  if (ingestion) {
    result.ingestion = ingestion;
  }
  return result;
}

/**
 * Build the topEvents params for a grouped timeseries query.
 *
 * Mirrors the Sentry UI: `groupBy` carries the group-by columns plus the
 * aggregates (and the sort column, which Sentry requires to be selected),
 * and the "Other" series is only requested for a single-axis, single-query
 * widget.
 */
function buildTopEventsParams(
  widget: DashboardWidget,
  columns: string[],
  aggregates: string[],
  orderby: string | undefined,
): Pick<
  EventsTimeseriesQuery,
  "groupBy" | "sort" | "topEvents" | "excludeOther"
> {
  const { fields, sort } = resolveEventsSort({
    fields: [...columns, ...aggregates],
    sort: orderby ?? null,
  });
  const params: ReturnType<typeof buildTopEventsParams> = {
    groupBy: fields,
    ...(sort !== undefined && { sort }),
    topEvents: widget.limit ?? 5,
  };
  if (aggregates.length !== 1 || (widget.queries?.length ?? 1) !== 1) {
    params.excludeOther = "1";
  }
  return params;
}

/**
 * Query time-series data for a chart widget.
 *
 * Calls `GET /organizations/{org}/events-timeseries/` with params derived
 * from the widget's queries (aggregates, conditions, columns for grouping).
 *
 * @param regionUrl - Region base URL
 * @param orgSlug - Organization slug
 * @param widget - Dashboard widget definition
 * @param statsPeriod - Time period (e.g., "24h")
 * @param options - Additional query options
 */
/** Common params for widget query functions */
type WidgetQueryParams = {
  getTransformationSupport: () => Promise<boolean>;
  regionUrl: string;
  orgSlug: string;
  widget: DashboardWidget;
  /** Relative period (e.g., "24h"). Omit when using absolute start/end. */
  statsPeriod?: string | undefined;
  /** Absolute start datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  start?: string | undefined;
  /** Absolute end datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  end?: string | undefined;
  /** Pre-computed total seconds for interval computation (for absolute ranges). */
  periodSeconds?: number | undefined;
  options?: WidgetQueryOptions;
};

type EventsTimeseriesQuery = ListOrganizationEventsTimeseriesData["query"] &
  Partial<Record<`transformations[${number}]`, string[]>>;

/** Widget query params once the widget's type has resolved to a dataset. */
type DatasetWidgetQueryParams = WidgetQueryParams & { dataset: EventsDataset };

async function queryWidgetTimeseries(
  params: DatasetWidgetQueryParams,
): Promise<TimeseriesResult | TransformedTimeseriesResult> {
  const {
    regionUrl,
    orgSlug,
    widget,
    dataset,
    statsPeriod,
    start,
    end,
    periodSeconds,
    options = {},
  } = params;
  const allSeries: TimeseriesResult["series"] = [];
  const transformed = hasTransformations(widget);
  const queries: TransformedTimeseriesResult["queries"] = [];
  const interval =
    options.interval ??
    computeOptimalInterval(statsPeriod, widget, periodSeconds);
  let ingestion: TimeseriesIngestion | undefined;

  for (const [queryIndex, query] of (widget.queries ?? []).entries()) {
    const aggregates = query.aggregates ?? [];
    const columns = query.columns ?? [];

    const reqParams: EventsTimeseriesQuery = omitUndefined({
      yAxis: aggregates,
      query: query.conditions || undefined,
      dataset,
      statsPeriod,
      start,
      end,
      interval,
      environment: options.environment,
      project: options.project,
      // Group-by columns enable topEvents mode
      ...(columns.length > 0 &&
        buildTopEventsParams(widget, columns, aggregates, query.orderby)),
    });

    for (const [index, transformations] of Object.entries(
      query.transformations ?? {},
    )) {
      if (
        !/^(0|[1-9][0-9]*)$/.test(index) ||
        Number(index) >= aggregates.length
      ) {
        throw new ValidationError(
          "Saved transformations must reference an existing yAxis position",
          "transformations",
        );
      }
      if (transformations.length > 0) {
        reqParams[`transformations[${Number(index)}]`] = transformations;
      }
    }

    // oxlint-disable-next-line no-await-in-loop -- widgets already fan out at ORG_FANOUT_CONCURRENCY; a widget's queries run in turn so the total stays at that cap
    const result = await listOrganizationEventsTimeseries({
      ...getSdkClientConfig(regionUrl),
      path: { organization_id_or_slug: orgSlug },
      query: reqParams,
    });
    const data = unwrapValidatedResult(
      result,
      "Failed to query widget data",
      EventsTimeseriesResponseSchema,
      `/organizations/${orgSlug}/events-timeseries/`,
    );

    if (transformed) {
      validateTransformedResponse(
        data,
        aggregates,
        query.transformations ?? {},
      );
      queries.push({
        queryIndex,
        requestedInterval: interval,
        yAxes: aggregates,
        transformations: query.transformations ?? {},
        response: data,
      });
    } else {
      const parsed = parseEventsTimeseriesResponse(data, aggregates);
      allSeries.push(...parsed.series);
      ingestion = slowerIngestion(ingestion, parsed.ingestion);
    }
  }

  if (transformed) {
    return { type: "transformed_timeseries", queries };
  }
  const timeseries: TimeseriesResult = {
    type: "timeseries",
    series: allSeries,
  };
  if (ingestion) {
    timeseries.ingestion = ingestion;
  }
  return timeseries;
}

function hasTransformations(widget: DashboardWidget): boolean {
  return (widget.queries ?? []).some((query) =>
    Object.values(query.transformations ?? {}).some(
      (transformations) => transformations.length > 0,
    ),
  );
}

function validateTransformedResponse(
  response: EventsTimeseriesResponse,
  axes: string[],
  transformations: Record<string, string[]>,
): void {
  if (axes.length === 0 || response.timeSeries.length % axes.length !== 0) {
    throw new ValidationError(
      "The server returned an incompatible transformed axis layout",
      "transformations",
    );
  }
  for (const [index, series] of response.timeSeries.entries()) {
    const axisIndex = index % axes.length;
    if (series.yAxis !== axes[axisIndex]) {
      throw new ValidationError(
        "The server returned an incompatible transformed axis order",
        "transformations",
      );
    }
    if (
      (transformations[String(axisIndex)]?.length ?? 0) > 0 &&
      series.values.some(
        (bucket) =>
          typeof bucket.filled !== "boolean" ||
          typeof bucket.smoothed !== "boolean",
      )
    ) {
      throw new ValidationError(
        "The server did not confirm execution of the saved transformations. The feature may be unavailable on this server.",
        "transformations",
      );
    }
  }
}

/**
 * Query tabular data for a table or big_number widget.
 *
 * Calls `GET /organizations/{org}/events/` with params derived
 * from the widget's query (fields, conditions, sort, limit).
 *
 * @param regionUrl - Region base URL
 * @param orgSlug - Organization slug
 * @param widget - Dashboard widget definition
 * @param statsPeriod - Time period (e.g., "24h")
 * @param options - Additional query options
 */
async function queryWidgetTable(
  params: DatasetWidgetQueryParams,
): Promise<TableResult> {
  const {
    regionUrl,
    orgSlug,
    widget,
    dataset,
    statsPeriod,
    start,
    end,
    options = {},
  } = params;
  const query = widget.queries?.[0];
  const fields = query?.fields ?? [
    ...(query?.columns ?? []),
    ...(query?.aggregates ?? []),
  ];
  const request = resolveEventsSort({
    fields,
    sort: query?.orderby ?? null,
  });

  const result = await listOrganizationEvents({
    ...getSdkClientConfig(regionUrl),
    path: { organization_id_or_slug: orgSlug },
    query: omitUndefined({
      field: request.fields,
      query: query?.conditions || undefined,
      dataset,
      statsPeriod,
      start,
      end,
      sort: request.sort,
      per_page: widget.limit ?? 10,
      environment: options.environment,
      project: options.project,
    }),
  });
  const data = unwrapValidatedResult(
    result,
    "Failed to query widget data",
    EventsTableResponseSchema,
    `/organizations/${orgSlug}/events/`,
  );

  const meta = data.meta;
  const columns = fields.map((name) => ({
    name,
    type: meta?.fields?.[name],
    unit: meta?.units?.[name],
  }));

  return { type: "table", columns, rows: data.data };
}

/**
 * Dispatch a widget data query to the appropriate endpoint.
 *
 * Routes by display type:
 * - Chart types (line, area, bar) → events-timeseries
 * - Table types (table, top_n) → events (tabular)
 * - big_number → events with per_page=1, wrapped as scalar
 * - Others → unsupported
 *
 * Catches errors and returns `{ type: "error" }` so one failing widget
 * doesn't break the entire dashboard render.
 */
async function queryWidgetData(
  params: WidgetQueryParams,
): Promise<WidgetDataResult> {
  const { widget } = params;
  const transformed = hasTransformations(widget);
  if (
    transformed &&
    (!["spans", "logs", "tracemetrics"].includes(widget.widgetType ?? "") ||
      !TIMESERIES_DISPLAY_TYPES.has(widget.displayType ?? ""))
  ) {
    return {
      type: "unsupported",
      reason: `Saved transformations are not supported for ${widget.widgetType} ${widget.displayType} widgets`,
    };
  }

  // Text widgets carry markdown in `description`, no API query needed
  if (widget.displayType === "text") {
    const description = (widget as Record<string, unknown>)["description"];
    return {
      type: "text",
      content: typeof description === "string" ? description : "",
    } satisfies TextResult;
  }

  const { displayType } = widget;
  if (displayType === null) {
    return {
      type: "unsupported",
      reason: "Widget has no display type",
    };
  }

  const dataset = mapWidgetTypeToDataset(widget.widgetType);
  if (!dataset) {
    return {
      type: "unsupported",
      reason: `Widget type '${widget.widgetType ?? "unknown"}' is not yet supported`,
    };
  }

  try {
    if (transformed && !(await params.getTransformationSupport())) {
      return {
        type: "unsupported",
        reason:
          "Saved transformations require the explore-interpolation-and-smoothing feature, which is unavailable for this organization",
      };
    }
    // Chart types → timeseries
    if (TIMESERIES_DISPLAY_TYPES.has(displayType)) {
      return await queryWidgetTimeseries({ ...params, dataset });
    }

    // big_number → single scalar value
    if (widget.displayType === "big_number") {
      const tableResult = await queryWidgetTable({
        ...params,
        dataset,
        widget: { ...widget, limit: 1 },
      });
      const row = tableResult.rows[0];
      const firstColumn = tableResult.columns[0];
      return {
        type: "scalar",
        value: firstColumn ? measuredValue(row?.[firstColumn.name]) : null,
        unit: firstColumn?.unit,
      } satisfies ScalarResult;
    }

    // Table types → tabular
    if (TABLE_DISPLAY_TYPES.has(displayType)) {
      return await queryWidgetTable({ ...params, dataset });
    }

    return {
      type: "unsupported",
      reason: `Display type '${displayType}' is not yet supported`,
    };
  } catch (error) {
    // Best-effort catch: the other widgets still render. Report through the
    // shared policy so 401–499 failures are silenced and 400s keep API context.
    reportCliError(error);
    return {
      type: "error",
      message: widgetErrorMessage(error),
    } satisfies ErrorResult;
  }
}

/**
 * One-line widget failure message. Keeps the API's `detail`, which explains
 * why the widget's query was rejected; the status line alone does not.
 */
function widgetErrorMessage(error: unknown): string {
  const message = stringifyUnknown(error);
  const detail =
    error instanceof ApiError
      ? error.detail?.replace(/\s+/g, " ").trim()
      : undefined;
  // Bodyless responses fall back to the status text, already in the message.
  return detail && !message.includes(detail)
    ? `${message}: ${detail}`
    : message;
}

/**
 * Query data for all widgets in a dashboard in parallel.
 *
 * Uses a concurrency limit to avoid overwhelming the API.
 * Failed queries produce `{ type: "error" }` results rather than
 * throwing, so the dashboard can still render partial data.
 *
 * @param regionUrl - Region base URL
 * @param orgSlug - Organization slug
 * @param dashboard - Full dashboard detail with widgets
 * @param options - Query options (period override, environment filter)
 * @returns Map of widget index → query result
 */
export async function queryAllWidgets(
  regionUrl: string,
  orgSlug: string,
  dashboard: DashboardDetail,
  options: WidgetQueryOptions = {},
): Promise<Map<number, WidgetDataResult>> {
  const widgets = dashboard.widgets ?? [];
  // When absolute start/end are provided, skip relative statsPeriod —
  // the API treats them as mutually exclusive.
  const statsPeriod =
    options.start || options.end
      ? undefined
      : (options.period ?? dashboard.period ?? "24h");

  // Merge dashboard-level filters with caller overrides
  const mergedOptions: WidgetQueryOptions = {
    ...options,
    environment: options.environment ?? dashboard.environment ?? undefined,
    project: options.project ?? dashboard.projects ?? undefined,
  };

  let transformationSupport: Promise<boolean> | undefined;
  const getTransformationSupport = () =>
    (transformationSupport ??= getOrganization(orgSlug).then(
      (organization) =>
        organization.features?.includes(
          "explore-interpolation-and-smoothing",
        ) ?? false,
    ));

  const widgetResults = await mapBounded(
    widgets,
    async (widget): Promise<WidgetDataResult> => {
      try {
        return await queryWidgetData({
          getTransformationSupport,
          regionUrl,
          orgSlug,
          widget,
          statsPeriod,
          start: options.start,
          end: options.end,
          periodSeconds: options.periodSeconds,
          options: mergedOptions,
        });
      } catch (error) {
        return {
          type: "error",
          message: error ? stringifyUnknown(error) : "Unknown error",
        };
      }
    },
    ORG_FANOUT_CONCURRENCY,
  );
  return new Map(widgetResults.entries());
}

/** Material unintentional drops for one dataset of a dashboard's widgets. */
export type DashboardDroppedData = DroppedEventsSummary & {
  dataset: DashboardDroppedEventsDataset;
};

/**
 * Fetch unintentional drops for each dataset of the dashboard's time-series
 * widgets, over the dashboard's projects, environments, and time range rather
 * than each widget's query. Datasets whose drops are not material, or whose
 * fetch fails, are left out so dropped data never fails the dashboard.
 *
 * @param orgSlug - Organization slug
 * @param dashboard - Full dashboard detail with widgets
 * @param options - Time range (period or start/end), as for queryAllWidgets
 * @returns One entry per dataset with material drops, in widget order
 */
export async function queryDashboardDroppedData(
  orgSlug: string,
  dashboard: DashboardDetail,
  options: Pick<WidgetQueryOptions, "period" | "start" | "end"> = {},
): Promise<DashboardDroppedData[]> {
  const statsPeriod =
    options.start || options.end
      ? undefined
      : (options.period ?? dashboard.period ?? "24h");
  const results = await Promise.all(
    dashboardDroppedEventsDatasets(dashboard.widgets ?? []).map(
      async (dataset): Promise<DashboardDroppedData | null> => {
        try {
          const response = await getDroppedEvents(
            orgSlug,
            omitUndefined({
              dataset,
              projectId: dashboard.projects?.map(String),
              environment: dashboard.environment,
              statsPeriod,
              start: options.start,
              end: options.end,
            }),
          );
          const summary = summarizeDroppedEvents(response);
          return summary ? { dataset, ...summary } : null;
        } catch (error) {
          logger.debug(`Failed to fetch dropped ${dataset} data`, error);
          return null;
        }
      },
    ),
  );
  return results.filter((result) => result !== null);
}
