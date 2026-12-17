/**
 * Sentry Explore/Discover API — tabular and time-series event queries.
 *
 * Wraps the `events/` and `events-timeseries/` endpoints used by the Sentry
 * Explore UI, with user-specified aggregates, datasets, filters, and time ranges.
 */

import {
  type ListOrganizationEventsTimeseriesData,
  listOrganizationEvents,
  listOrganizationEventsTimeseries,
  type OrganizationEventsTimeseriesResponse,
} from "@sentry/api";
import { resolveEventsSort } from "@sentry/toolkit-core/events-sort";

import type { EventsTableResponse } from "../../types/dashboard.js";
import { EventsTableResponseSchema } from "../../types/dashboard.js";
import type { EventsDataset } from "../datasets.js";
import { stringifyUnknown } from "../errors.js";
import { resolveOrgRegion } from "../region.js";
import { getSdkClientConfig } from "../sentry-sdk-client.js";
import {
  API_MAX_PER_PAGE,
  getOrgSdkConfig,
  MAX_PAGINATION_PAGES,
  paginate,
  type PaginatedResponse,
  paginatedResponse,
  unwrapPaginatedResult,
  unwrapResult,
  validateResponse,
} from "./infrastructure.js";
import { omitUndefined } from "../omit-undefined.js";

/** Options for querying the Explore/Events endpoint. */
export type ExploreQueryOptions = {
  /** Fields to request — columns, aggregates, or equations */
  fields: string[];
  /** Dataset to query. Defaults to `errors`. */
  dataset?: EventsDataset;
  /** Sentry search query filter */
  query?: string | undefined;
  /**
   * Numeric project ID, sent as the `project` param. `project:<slug>` in
   * `query` only matches projects the requester is a member of, so a valid
   * slug can 400 with "not actively selected" (#1317).
   */
  projectId?: number | undefined;
  /**
   * Sort field. Prefix with `-` for descending.
   * Every Events dataset accepts it as long as the sort column is in
   * `fields`; resolve both with `resolveEventsSort` from
   * `@sentry/toolkit-core/events-sort`. A stable sort is required for correct
   * offset-based cursor pagination on grouped aggregate queries (#1519).
   */
  sort?: string | undefined;
  /** Maximum number of rows to return */
  limit?: number;
  /** Pagination cursor */
  cursor?: string | undefined;
  /** Relative time period (e.g., "24h", "7d"). Mutually exclusive with start/end. */
  statsPeriod?: string | undefined;
  /** Absolute start datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  start?: string | undefined;
  /** Absolute end datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  end?: string | undefined;
  /** Keep only results from traces that also match these queries. */
  crossEventQueries?: CrossEventQueries | undefined;
};

/**
 * Cross event queries, as the Explore page calls them: queries on spans,
 * logs, or metrics that a result's trace must also match, each repeatable.
 * A trace matches every query. Sentry applies them to the RPC datasets
 * (spans, logs, metrics) and ignores them on errors.
 */
export type CrossEventQueries = {
  spans?: readonly string[] | undefined;
  logs?: readonly string[] | undefined;
  metrics?: readonly string[] | undefined;
};

/** The `spanQuery`, `logQuery` and `metricQuery` params of `queries`. */
function crossEventQueryParams(queries: CrossEventQueries | undefined) {
  const list = (values: readonly string[] | undefined) =>
    values?.length ? [...values] : undefined;
  return {
    spanQuery: list(queries?.spans),
    logQuery: list(queries?.logs),
    metricQuery: list(queries?.metrics),
  };
}

/**
 * Options for a time series, with environment filters in `query`. `fields`
 * holds the aggregates; `groupBy` splits each into its top groups.
 */
export type ExploreTimeSeriesQueryOptions = Pick<
  ExploreQueryOptions,
  | "fields"
  | "dataset"
  | "query"
  | "projectId"
  | "sort"
  | "statsPeriod"
  | "start"
  | "end"
  | "crossEventQueries"
> & {
  /** Bucket width as a duration, such as `5m`. Must be valid for the requested range. */
  interval: string;
  /** Columns to group by. Each aggregate gets one series per top group. */
  groupBy?: string[] | undefined;
  /** Number of top groups, 1 to {@link MAX_TOP_EVENTS}. Default {@link EXPLORE_TOP_EVENTS}. */
  limit?: number | undefined;
};

type EventsTimeseriesQuery = ListOrganizationEventsTimeseriesData["query"];

/** Groups a dashboard chart widget with group-by columns shows when it sets no limit. */
const DEFAULT_TOP_EVENTS = 5;

/** Groups the Explore page charts (`TOP_EVENTS_LIMIT` in Sentry's `topEventsConstants.ts`). */
export const EXPLORE_TOP_EVENTS = 9;

/** Most groups `events-timeseries` returns (`MAX_TOP_EVENTS` in Sentry). */
export const MAX_TOP_EVENTS = 10;

/**
 * Build the topEvents params for a grouped timeseries query.
 *
 * Mirrors the Sentry UI: `groupBy` carries the group-by columns plus the
 * aggregates (and the sort column, which Sentry requires to be selected).
 * Sentry adds an "Other" series per aggregate for the events outside the top
 * groups, unless `excludeOther` is set.
 */
export function buildTopEventsParams(options: {
  columns: readonly string[];
  aggregates: readonly string[];
  sort?: string | null | undefined;
  limit?: number | undefined;
  excludeOther?: boolean | undefined;
}): Pick<
  EventsTimeseriesQuery,
  "groupBy" | "sort" | "topEvents" | "excludeOther"
> {
  const { columns, aggregates } = options;
  const { fields, sort } = resolveEventsSort({
    fields: [...columns, ...aggregates],
    sort: options.sort ?? null,
  });
  return omitUndefined({
    groupBy: fields,
    sort,
    topEvents: options.limit ?? DEFAULT_TOP_EVENTS,
    excludeOther: options.excludeOther ? ("1" as const) : undefined,
  });
}

type SdkTimeSeries = OrganizationEventsTimeseriesResponse["timeSeries"][number];

/**
 * The SDK response with the backend's string-valued aggregates preserved.
 * `max(timestamp)` returns an ISO date and `latest_event()` an event ID;
 * neither is represented by the SDK's numeric bucket type.
 */
export type EventsTimeSeriesResponse = Omit<
  OrganizationEventsTimeseriesResponse,
  "timeSeries"
> & {
  /** One series per aggregate, including bucket accuracy and completeness metadata. */
  timeSeries: (Omit<SdkTimeSeries, "values"> & {
    /** Buckets retain API timestamps in milliseconds and null values for missing data. */
    values: (Omit<SdkTimeSeries["values"][number], "value"> & {
      /** Aggregate result, without coercion of strings or missing values. */
      value: number | string | null;
    })[];
  })[];
};

/**
 * Query aggregate values over time, without pagination. With `groupBy`, each
 * aggregate returns one series per top group, each naming its group in
 * `groupBy`, plus an "Other" series, as on the Explore page.
 *
 * Returns the complete API response, including sampling and ingestion metadata.
 */
export async function queryEventsTimeSeries(
  orgSlug: string,
  options: ExploreTimeSeriesQueryOptions,
): Promise<EventsTimeSeriesResponse> {
  const result = await listOrganizationEventsTimeseries({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug },
    query: omitUndefined({
      dataset: options.dataset ?? "errors",
      yAxis: options.fields,
      query: options.query || undefined,
      project:
        options.projectId === undefined ? undefined : [options.projectId],
      interval: options.interval,
      statsPeriod:
        options.start || options.end
          ? undefined
          : (options.statsPeriod ?? "24h"),
      start: options.start,
      end: options.end,
      ...crossEventQueryParams(options.crossEventQueries),
      ...(options.groupBy !== undefined &&
        options.groupBy.length > 0 &&
        buildTopEventsParams({
          columns: options.groupBy,
          aggregates: options.fields,
          sort: options.sort,
          limit: options.limit ?? EXPLORE_TOP_EVENTS,
        })),
    }),
  });
  return unwrapResult<EventsTimeSeriesResponse>(
    result,
    "Failed to query events time series",
  );
}

/**
 * Fetch a single page of events from the Explore/Events endpoint.
 *
 * Internal helper used by {@link queryEvents} for both single-page and
 * multi-page (auto-paginating) fetches.
 *
 * @param regionUrl - Resolved region base URL
 * @param orgSlug - Organization slug
 * @param options - Query options
 * @param perPage - Number of rows to request per page
 * @returns Paginated response with tabular data and field metadata
 */
async function fetchEventsPage(
  regionUrl: string,
  orgSlug: string,
  options: ExploreQueryOptions,
  perPage: number,
): Promise<PaginatedResponse<EventsTableResponse>> {
  const result = await listOrganizationEvents({
    ...getSdkClientConfig(regionUrl),
    path: { organization_id_or_slug: orgSlug },
    query: omitUndefined({
      dataset: options.dataset ?? "errors",
      field: options.fields,
      query: options.query || undefined,
      project:
        options.projectId === undefined ? undefined : [options.projectId],
      sort: options.sort || undefined,
      per_page: perPage,
      statsPeriod:
        options.start || options.end
          ? undefined
          : (options.statsPeriod ?? "24h"),
      start: options.start,
      end: options.end,
      cursor: options.cursor,
      ...crossEventQueryParams(options.crossEventQueries),
    }),
  });
  const page = unwrapPaginatedResult<unknown>(result, "Failed to query events");
  const data: EventsTableResponse = validateResponse(
    EventsTableResponseSchema,
    page.data,
    `/organizations/${orgSlug}/events/`,
    page.response?.status ?? 0,
  );
  return paginatedResponse(data, page.nextCursor);
}

/** Metric metadata returned by {@link queryMetricsMeta}. */
export type MetricMeta = {
  name: string;
  type: string;
  unit: string;
};

/**
 * Discover available metrics for an org via the Events API.
 *
 * Queries `dataset=tracemetrics` with meta-fields (`metric.name`, etc.)
 * — the same technique the Sentry Explore Metrics UI uses.
 *
 * Auto-paginates to collect all available metrics (bounded by
 * {@link MAX_PAGINATION_PAGES} to prevent runaway loops).
 */
export async function queryMetricsMeta(
  orgSlug: string,
  options?: {
    statsPeriod?: string;
    start?: string;
    end?: string;
    project?: string | undefined;
    /** Numeric ID for `project`; when set, replaces the `project:<slug>` filter. */
    projectId?: number | undefined;
  },
): Promise<MetricMeta[]> {
  const regionUrl = await resolveOrgRegion(orgSlug);
  const query =
    options?.project && options.projectId === undefined
      ? `project:${options.project}`
      : undefined;

  const baseOptions: ExploreQueryOptions = {
    fields: ["metric.name", "metric.type", "metric.unit"],
    dataset: "tracemetrics",
    query,
    projectId: options?.projectId,
    statsPeriod:
      options?.start || options?.end
        ? undefined
        : (options?.statsPeriod ?? "7d"),
    start: options?.start,
    end: options?.end,
  };

  const allRows: Record<string, unknown>[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_PAGINATION_PAGES; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the cursor from the page before
    const result = await fetchEventsPage(
      regionUrl,
      orgSlug,
      { ...baseOptions, cursor },
      API_MAX_PER_PAGE,
    );

    allRows.push(...result.data.data);

    if (!result.nextCursor) {
      break;
    }
    cursor = result.nextCursor;
  }

  return allRows.map((row) => ({
    name: stringifyUnknown(row["metric.name"] ?? ""),
    type: stringifyUnknown(row["metric.type"] ?? "distribution"),
    unit: stringifyUnknown(row["metric.unit"] ?? "none"),
  }));
}

/**
 * Query the Explore/Events endpoint for aggregate or tabular event data.
 *
 * Calls `GET /organizations/{org}/events/` with the specified fields, dataset,
 * query, sort, and time range. Supports all standard Sentry Explore fields
 * including aggregates like `count()`, `count_unique(user)`, `p50(span.duration)`.
 *
 * Limits above one page are fetched with {@link paginate}. Meta is taken from
 * the first page — it is identical across pages.
 *
 * @param orgSlug - Organization slug
 * @param options - Query options
 * @returns Paginated response with tabular data and field metadata
 */
export async function queryEvents(
  orgSlug: string,
  options: ExploreQueryOptions,
): Promise<PaginatedResponse<EventsTableResponse>> {
  const regionUrl = await resolveOrgRegion(orgSlug);
  let meta: EventsTableResponse["meta"];
  const { data, nextCursor } = await paginate(
    options,
    async (perPage, cursor) => {
      const page = await fetchEventsPage(
        regionUrl,
        orgSlug,
        { ...options, cursor },
        perPage,
      );
      // Meta is identical across pages; keep the first page's.
      meta ??= page.data.meta;
      return paginatedResponse(page.data.data, page.nextCursor);
    },
    25,
  );
  return paginatedResponse(
    { data, ...(meta !== undefined && { meta }) },
    nextCursor,
  );
}
