/**
 * Trace, Transaction, and Span API functions
 *
 * Functions for retrieving detailed traces, listing transactions, and listing spans.
 */

import {
  deleteOrganizationTraceItemAttributeContext,
  getOrganizationTrace,
  getOrganizationTraceMeta,
  type ListOrganizationTraceItemAttributesData,
  type ListOrganizationTraceItemAttributesQueryAttributeType,
  type ListOrganizationTraceItemAttributesQueryDataset,
  type ListOrganizationTraceItemAttributesResponse,
  listOrganizationEvents,
  listOrganizationTraceItemAttributes,
  retrieveProjectTraceItem,
  type UpdateOrganizationTraceItemAttributeContextData,
  updateOrganizationTraceItemAttributeContext,
} from "@sentry/api";
import pLimit from "p-limit";
import {
  vListOrganizationTraceItemAttributesResponse,
  vUpdateOrganizationTraceItemAttributeContextResponse,
} from "@sentry/api/valibot";
import { type InferOutput, safeParse } from "valibot";

import {
  type SpanListItem,
  type SpansResponse,
  SpansResponseSchema,
  type TraceItemAttributeDetails,
  TraceItemAttributeDetailsSchema,
  type TraceItemDetail,
  TraceItemDetailSchema,
  type TraceMeta,
  TraceMetaSchema,
  type TraceSpan,
  type TransactionListItem,
  type TransactionsResponse,
  TransactionsResponseSchema,
} from "../../types/index.js";

// Re-export so existing callers (api-client.ts, formatters/trace.ts) don't need to change.
export type { TraceItemAttribute, TraceItemDetail } from "../../types/index.js";

import { ApiError } from "../errors.js";
import { logger } from "../logger.js";
import { resolveOrgRegion } from "../region.js";
import { getSdkClientConfig } from "../sentry-sdk-client.js";
import { isAllDigits } from "../utils.js";

import {
  apiRequestToRegion,
  getOrgSdkConfig,
  paginate,
  type PaginatedResponse,
  paginatedResponse,
  unwrapPaginatedResult,
  unwrapResult,
  unwrapValidatedResult,
  validateResponse,
} from "./infrastructure.js";
import { omitUndefined } from "../omit-undefined.js";

const log = logger.withTag("api.traces");

// ---------------------------------------------------------------------------
// Trace item (span) detail types
// ---------------------------------------------------------------------------

/**
 * Attribute names from the trace-items detail endpoint that duplicate
 * fields already shown in the standard span output (KV table, JSON core
 * fields) or are EAP storage internals with no diagnostic value.
 *
 * Shared between `span view` (JSON `data` dict) and `formatSpanDetails`
 * (human KV rows) to keep filtering consistent.
 */
export const REDUNDANT_DETAIL_ATTRS = new Set([
  // Timing / storage internals
  "precise.start_ts",
  "precise.finish_ts",
  "received",
  "hash",
  "project_id",
  "client_sample_rate",
  "server_sample_rate",
  // Already shown in standard span fields
  "is_transaction",
  "span.duration",
  "span.self_time",
  "span.op",
  "span.name",
  "span.description",
  "span.category",
  "parent_span",
  "transaction",
  "transaction.op",
  "transaction.event_id",
  "transaction.span_id",
  "trace",
  "trace.status",
  "segment.name",
  "origin",
  "platform",
  "sdk.name",
  "sdk.version",
  "environment",
]);

// TraceItemAttribute and TraceItemDetail are defined with Zod schemas in
// src/types/sentry.ts and re-exported via the types barrel (src/types/index.ts).
// They are also re-exported from this module (see top of file) for callers
// that already import from traces.ts.

/**
 * First lookup window when the event time is unknown.
 * Matches the Sentry UI `DEFAULT_STATS_PERIOD`.
 */
export const TRACE_LOOKUP_STATS_PERIOD = "14d";

/**
 * Widened window if the first lookup returns no spans.
 * Matches the Sentry UI `maxPickableDays` fallback (90 days).
 */
export const TRACE_LOOKUP_FALLBACK_STATS_PERIOD = "90d";

/** Options for {@link getDetailedTrace}. */
type GetDetailedTraceOptions = {
  /** Extra attribute names to include on each span */
  additionalAttributes?: string[] | undefined;
  /**
   * Unix timestamp (seconds) of a known event in this trace.
   * The backend then searches ±1.5 days around it and does not widen.
   * Pass this only when the event time is known (e.g. `dateCreated`) —
   * never `Date.now()`.
   */
  timestamp?: number;
};

async function requestTrace(
  regionUrl: string,
  orgSlug: string,
  traceId: string,
  params: GetDetailedTraceOptions & { statsPeriod?: string },
): Promise<TraceSpan[]> {
  const result = await getOrganizationTrace({
    ...getSdkClientConfig(regionUrl),
    path: { organization_id_or_slug: orgSlug, trace_id: traceId },
    query: omitUndefined({
      timestamp:
        params.timestamp === undefined ? undefined : String(params.timestamp),
      statsPeriod: params.statsPeriod,
      additional_attributes: params.additionalAttributes,
    }),
  });
  const data = unwrapResult<TraceSpan[]>(result, "Failed to get trace");
  return data.map(normalizeTraceSpan);
}

/**
 * Get detailed trace with nested children structure.
 * Uses region-aware routing for multi-region support.
 *
 * The endpoint always returns spans from every project in the trace; it
 * ignores the `project` and `limit` params.
 *
 * Time window (matches the Sentry UI):
 * - Known event `timestamp` → one query around that instant (no retry).
 * - Unknown time → `statsPeriod=14d`, then `90d` if the first response is empty.
 *
 * @param orgSlug - Organization slug
 * @param traceId - The trace ID (from event.contexts.trace.trace_id)
 * @param options - Optional timestamp and additional attributes
 * @returns Array of root spans with nested children
 */
export async function getDetailedTrace(
  orgSlug: string,
  traceId: string,
  options: GetDetailedTraceOptions = {},
): Promise<TraceSpan[]> {
  const regionUrl = await resolveOrgRegion(orgSlug);
  const shared = { additionalAttributes: options.additionalAttributes };
  const timestamp =
    options.timestamp !== undefined && Number.isFinite(options.timestamp)
      ? options.timestamp
      : undefined;

  if (timestamp !== undefined) {
    return await requestTrace(regionUrl, orgSlug, traceId, {
      ...shared,
      timestamp,
    });
  }

  const spans = await requestTrace(regionUrl, orgSlug, traceId, {
    ...shared,
    statsPeriod: TRACE_LOOKUP_STATS_PERIOD,
  });
  if (spans.length > 0) {
    return spans;
  }

  log.debug(
    `No spans for trace ${traceId} in ${TRACE_LOOKUP_STATS_PERIOD}; retrying ${TRACE_LOOKUP_FALLBACK_STATS_PERIOD}`,
  );
  return await requestTrace(regionUrl, orgSlug, traceId, {
    ...shared,
    statsPeriod: TRACE_LOOKUP_FALLBACK_STATS_PERIOD,
  });
}

type GetTraceItemDetailOptions = {
  traceId: string;
  itemType: "spans" | "logs";
};

/**
 * Fetch full attribute details for a single trace item via
 * `GET /projects/{org}/{project}/trace-items/{itemId}/`, which Sentry
 * publishes as experimental. Both span and log detail views use it.
 *
 * @param orgSlug - Organization slug
 * @param projectSlug - Project slug
 * @param itemId - The item ID (span ID or log sentry.item_id)
 * @param options - traceId (required by endpoint) and itemType ("spans" | "logs")
 */
export async function getTraceItemDetail(
  orgSlug: string,
  projectSlug: string,
  itemId: string,
  { traceId, itemType }: GetTraceItemDetailOptions,
): Promise<TraceItemDetail> {
  const result = await retrieveProjectTraceItem({
    ...getOrgSdkConfig(),
    path: {
      organization_id_or_slug: orgSlug,
      project_id_or_slug: projectSlug,
      item_id: itemId,
    },
    query: { trace_id: traceId, item_type: itemType },
  });
  return unwrapValidatedResult(
    result,
    "Failed to get trace item details",
    TraceItemDetailSchema,
    `/projects/${orgSlug}/${projectSlug}/trace-items/${itemId}/`,
  );
}

/**
 * Fetch full attribute details for a single span.
 *
 * @param orgSlug - Organization slug
 * @param projectSlug - Project slug
 * @param spanId - The 16-char hex span ID
 * @param traceId - The parent trace ID (required for lookup)
 */
export function getSpanDetails(
  orgSlug: string,
  projectSlug: string,
  spanId: string,
  traceId: string,
): Promise<TraceItemDetail> {
  return getTraceItemDetail(orgSlug, projectSlug, spanId, {
    traceId,
    itemType: "spans",
  });
}

// ---------------------------------------------------------------------------
// Trace item attribute discovery
// ---------------------------------------------------------------------------

type TraceItemAttributesQuery = NonNullable<
  ListOrganizationTraceItemAttributesData["query"]
>;

/** Trace item dataset accepted by the attributes endpoint (e.g. "spans", "logs"). */
export type TraceItemAttributeDataset =
  ListOrganizationTraceItemAttributesQueryDataset;

/** Attribute value type the attributes endpoint can filter on. */
export type TraceItemAttributeValueType =
  ListOrganizationTraceItemAttributesQueryAttributeType;

/**
 * An attribute key available on a trace item dataset (name, type, and whether
 * it is Sentry-defined or user-defined). This describes a key, not to be confused
 * with {@link TraceItemAttribute}, which is a key/value pair
 */
export type TraceItemAttributeDefinition =
  ListOrganizationTraceItemAttributesResponse[number];

/** Metadata returned for an attribute when `context` is requested. */
export type TraceItemAttributeContext = NonNullable<
  InferOutput<
    typeof vListOrganizationTraceItemAttributesResponse.item.entries.context
  >
>;

/** Options for {@link listTraceItemAttributes} */
export type ListTraceItemAttributesOptions = {
  /** Dataset to list attribute keys for */
  dataset: TraceItemAttributeDataset;
  /** Project IDs or slugs to scope to (omit for all accessible projects) */
  project?: Array<number | string> | undefined;
  /** Environment names to scope to */
  environment?: string[] | undefined;
  /** Only return attributes of these value types (filtered server-side) */
  attributeTypes?: TraceItemAttributeValueType[] | undefined;
  /** Only return attribute names containing this substring (case-sensitive) */
  substringMatch?: string | undefined;
  /**
   * Sentry search query. The result is limited to keys that co-occur
   * with all of those keys. `has:<key>` filters express this exactly.
   */
  query?: string | undefined;
  /** Relative time window, e.g. "24h" or "14d" (overrides start/end) */
  statsPeriod?: string | undefined;
  /** Absolute window start (ISO-8601) */
  start?: string | undefined;
  /** Absolute window end (ISO-8601) */
  end?: string | undefined;
  /**
   * Page size, sent as `per_page` Applied per attribute type, so total
   * results can exceed this value
   */
  perPage?: number | undefined;
  /**
   * Include each attribute's `context` metadata (description, examples,
   * deprecation)
   */
  context?: boolean | undefined;
  /** Pagination cursor from a previous page's `nextCursor` */
  cursor?: string | undefined;
  /** Aborts the request, including its retries */
  signal?: AbortSignal;
};

/**
 * List the attribute keys available on a trace item dataset via
 * `GET /organizations/{org}/trace-items/attributes/`.
 *
 * Empty filters are omitted rather than sent as empty params, and the
 * next-page cursor is parsed from the Link header.
 *
 * Use {@link getTraceItemDetail} for the values on a specific item.
 *
 * @param orgSlug - Organization slug
 * @param options - Dataset plus optional project, type, substring, query, and time filters
 * @returns Attribute definitions and an optional next-page cursor
 */
export async function listTraceItemAttributes(
  orgSlug: string,
  options: ListTraceItemAttributesOptions,
): Promise<PaginatedResponse<TraceItemAttributeDefinition[]>> {
  const config = getOrgSdkConfig();
  // `per_page` is accepted by the endpoint's paginator but missing from the
  // SDK's generated query type, so widen the type rather than cast the call.
  const query: TraceItemAttributesQuery & { per_page?: number } = omitUndefined(
    {
      dataset: options.dataset,
      project: options.project?.length ? options.project : undefined,
      environment: options.environment?.length
        ? options.environment
        : undefined,
      attributeType: options.attributeTypes?.length
        ? options.attributeTypes
        : undefined,
      substringMatch: options.substringMatch || undefined,
      query: options.query || undefined,
      statsPeriod: options.statsPeriod,
      start: options.start,
      end: options.end,
      expand: options.context ? ["context" as const] : undefined,
      per_page: options.perPage,
      cursor: options.cursor,
    },
  );
  const result = await listOrganizationTraceItemAttributes({
    ...config,
    path: { organization_id_or_slug: orgSlug },
    query,
    ...(options.signal && { signal: options.signal }),
  });
  return unwrapPaginatedResult<TraceItemAttributeDefinition[]>(
    result,
    `Failed to list ${options.dataset} attributes`,
  );
}

/** Options for {@link getTraceItemAttributeDetails} */
export type GetTraceItemAttributeDetailsOptions = {
  /** Attribute display name (`name`, not `key`) */
  attributeName: string;
  /** Attribute value type */
  attributeType: TraceItemAttributeValueType;
  /** Only match attributes from this source (default: prefer `sentry`) */
  attributeSource?:
    | TraceItemAttributeDefinition["attributeSource"]["source_type"]
    | undefined;
  /** Datasets to search (default: all) */
  datasets?: TraceItemAttributeDataset[] | undefined;
  /** Project ID or slug to scope to */
  project: string;
  /** Relative window, e.g. "14d" */
  statsPeriod?: string | undefined;
  /** Absolute window start (ISO-8601) */
  start?: string | undefined;
  /** Absolute window end (ISO-8601) */
  end?: string | undefined;
};

/**
 * Fetch one attribute's details via the
 * `GET /organizations/{org}/trace-items/attributes/details/` endpoint.
 *
 * @returns The details, or `undefined` on a 404: the endpoint is feature
 * flagged, and it only scans the first keys per dataset, so a listed
 * attribute can still be "not found" here
 * @throws {ApiError} for other failures
 */
export async function getTraceItemAttributeDetails(
  orgSlug: string,
  options: GetTraceItemAttributeDetailsOptions,
): Promise<TraceItemAttributeDetails | undefined> {
  const regionUrl = await resolveOrgRegion(orgSlug);
  let data: unknown;
  try {
    ({ data } = await apiRequestToRegion<unknown>(
      regionUrl,
      `/organizations/${encodeURIComponent(orgSlug)}/trace-items/attributes/details/`,
      {
        params: {
          attributeName: options.attributeName,
          attributeType: options.attributeType,
          attributeSource: options.attributeSource,
          dataset: options.datasets?.length ? options.datasets : undefined,
          project: options.project,
          statsPeriod: options.statsPeriod,
          start: options.start,
          end: options.end,
        },
      },
    ));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return;
    }
    throw error;
  }
  const parsed = safeParse(TraceItemAttributeDetailsSchema, data);
  if (!parsed.success) {
    log.debug("Unexpected attribute details response", parsed.issues);
    return;
  }
  return parsed.output;
}

// ---------------------------------------------------------------------------
// Trace item attribute context (authored brief, details, and examples)
// ---------------------------------------------------------------------------

type AttributeContextBody =
  UpdateOrganizationTraceItemAttributeContextData["body"];

/** Dataset that attribute context can be saved in or deleted from. */
export type AttributeContextDataset = NonNullable<
  AttributeContextBody["datasets"]
>[number];

/** One or more datasets, as the context endpoint requires. */
export type AttributeContextDatasets = [
  AttributeContextDataset,
  ...AttributeContextDataset[],
];

/** Attribute type that Sentry stores context for (never `array`). */
export type AttributeContextType = AttributeContextBody["attributeType"];

/** One dataset's saved context, as the context endpoint returns it. */
export type SavedAttributeContext = Extract<
  InferOutput<typeof vUpdateOrganizationTraceItemAttributeContextResponse>,
  { contexts: unknown }
>["contexts"][number];

/** Where an attribute's context lives: which attribute, datasets, and scope. */
type AttributeContextTarget = {
  /** Attribute key, sent in the path */
  attributeKey: string;
  /** The attribute's stored type */
  attributeType: AttributeContextType;
  /** Datasets to save in or delete from, all at once */
  datasets: AttributeContextDatasets;
  /** Project ID or slug, or `"-1"` for organization-wide context */
  project: string;
};

/** Options for {@link saveAttributeContext}. Omit a field to keep its stored value. */
export type SaveAttributeContextOptions = AttributeContextTarget & {
  /** Short description, at most 280 characters. Required to create context */
  brief?: string | undefined;
  /** Longer notes, sent as `additionalContext` */
  additionalContext?: string | undefined;
  /** Example values; replaces the stored list */
  examples?: string[] | undefined;
};

function attributeContextPath(orgSlug: string, attributeKey: string): string {
  return `/organizations/${encodeURIComponent(orgSlug)}/trace-items/attributes/${encodeURIComponent(attributeKey)}/context/`;
}

/**
 * Create or update an attribute's context via
 * `PUT /organizations/{org}/trace-items/attributes/{key}/context/`.
 *
 * Always sends `datasets`, so Sentry always answers with a `contexts` list,
 * and sends only the fields given: Sentry keeps the stored value of any it
 * doesn't receive. Sentry saves every dataset or none.
 *
 * @returns The saved context for each dataset, in the order sent
 * @throws {ApiError} 404 when the organization doesn't have the feature, and
 * 400 for a Sentry-defined attribute, one not in stored data, or a new
 * context without a brief
 */
export async function saveAttributeContext(
  orgSlug: string,
  options: SaveAttributeContextOptions,
): Promise<SavedAttributeContext[]> {
  // Sending the same context again leaves the same stored context.
  const config = getOrgSdkConfig({ idempotent: true });
  const result = await updateOrganizationTraceItemAttributeContext({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      key: options.attributeKey,
    },
    query: { project: options.project },
    body: omitUndefined({
      attributeType: options.attributeType,
      datasets: options.datasets,
      brief: options.brief,
      additionalContext: options.additionalContext,
      examples: options.examples,
    }),
  });
  const data = unwrapValidatedResult(
    result,
    `Failed to save context for attribute '${options.attributeKey}'`,
    vUpdateOrganizationTraceItemAttributeContextResponse,
    attributeContextPath(orgSlug, options.attributeKey),
  );
  return "contexts" in data ? data.contexts : [data];
}

/**
 * Delete an attribute's context via
 * `DELETE /organizations/{org}/trace-items/attributes/{key}/context/`.
 *
 * Sentry succeeds even when there is no context to delete. Deleting a
 * project's context makes the attribute fall back to any organization-wide
 * context.
 *
 * @throws {ApiError} 404 when the organization doesn't have the feature, and
 * 400 for a Sentry-defined attribute
 */
export async function deleteAttributeContext(
  orgSlug: string,
  options: AttributeContextTarget,
): Promise<void> {
  // Deleting context that is already gone succeeds, so a retry is safe.
  const config = getOrgSdkConfig({ idempotent: true });
  const result = await deleteOrganizationTraceItemAttributeContext({
    ...config,
    path: {
      organization_id_or_slug: orgSlug,
      key: options.attributeKey,
    },
    query: {
      dataset: options.datasets,
      attributeType: options.attributeType,
      project: options.project,
    },
  });
  unwrapResult(
    result,
    `Failed to delete context for attribute '${options.attributeKey}'`,
  );
}

/**
 * Fetch high-level metadata for a trace.
 *
 * Uses the org-scoped trace-meta endpoint to retrieve counts for spans, errors,
 * logs, and performance issues. This is useful for lightweight trace
 * references without fetching the full trace tree.
 */
export async function getTraceMeta(
  orgSlug: string,
  traceId: string,
  statsPeriod = "14d",
): Promise<TraceMeta> {
  const config = getOrgSdkConfig();
  const result = await getOrganizationTraceMeta({
    ...config,
    path: { organization_id_or_slug: orgSlug, trace_id: traceId },
    query: { statsPeriod },
  });
  return unwrapValidatedResult<TraceMeta>(
    result,
    "Failed to get trace metadata",
    TraceMetaSchema,
    `/organizations/${orgSlug}/trace-meta/${traceId}/`,
  );
}

// ---------------------------------------------------------------------------
// Shared span detail helpers
// ---------------------------------------------------------------------------

/** Concurrency for parallel detail fetches (shared between trace/span view) */
const SPAN_DETAIL_CONCURRENCY = 15;

/**
 * Convert a trace-items attribute array into a key-value dict,
 * filtering out attributes already shown in the standard span fields
 * and EAP storage internals (tags[], precise timestamps, etc.).
 */
export function attributesToDict(
  attributes: TraceItemDetail["attributes"],
): Record<string, unknown> {
  return Object.fromEntries(
    attributes
      .filter(
        (a) =>
          !(REDUNDANT_DETAIL_ATTRS.has(a.name) || a.name.startsWith("tags[")),
      )
      .map((a) => [a.name, a.value]),
  );
}

/** Options for {@link fetchMultiSpanDetails} */
export type FetchMultiSpanDetailsOptions = {
  /** Organization slug */
  org: string;
  /** Project slug to use when a span has no project_slug */
  fallbackProject: string;
  /** The parent trace ID (required by the API) */
  traceId: string;
  /** Callback fired after each successful fetch for progress reporting */
  onProgress?: ((done: number, total: number) => void) | undefined;
};

/**
 * Fetch full attribute details for multiple spans in parallel.
 *
 * Uses p-limit to cap concurrency at {@link SPAN_DETAIL_CONCURRENCY}.
 * Failures for individual spans are logged as warnings — callers
 * still get partial results for the spans that succeeded.
 *
 * @param spans - Spans to fetch details for (must have span_id and optionally project_slug)
 * @param options - Org, project, traceId, and optional progress callback
 * @returns Map of span_id to detail
 */
export async function fetchMultiSpanDetails(
  spans: Array<{ span_id: string; project_slug?: string | undefined }>,
  options: FetchMultiSpanDetailsOptions,
): Promise<Map<string, TraceItemDetail>> {
  const { org, fallbackProject, traceId, onProgress } = options;
  const limit = pLimit(SPAN_DETAIL_CONCURRENCY);
  const details = new Map<string, TraceItemDetail>();
  let completed = 0;
  const total = spans.length;

  await limit.map(spans, async (span) => {
    const projectSlug = span.project_slug || fallbackProject;
    // Without a project slug the detail URL would be malformed
    // (/projects/{org}//trace-items/...). Skip rather than issue a
    // request that is guaranteed to fail. Happens for org-scoped
    // targets where neither the span nor the fallback has a project.
    if (!projectSlug) {
      log.debug(
        `Skipping detail fetch for span ${span.span_id}: no project slug available`,
      );
      completed += 1;
      onProgress?.(completed, total);
      return;
    }
    try {
      const detail = await getSpanDetails(
        org,
        projectSlug,
        span.span_id,
        traceId,
      );
      details.set(span.span_id, detail);
    } catch {
      log.warn(`Could not fetch details for span ${span.span_id}`);
    }
    completed += 1;
    onProgress?.(completed, total);
  });

  return details;
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/**
 * The trace detail API (`/trace/{id}/`) returns each span's unique identifier
 * as `event_id` rather than `span_id`. The value is the same 16-hex-char span
 * ID that `parent_span_id` references on child spans. We copy it to `span_id`
 * so the rest of the codebase can use a single, predictable field name.
 */
export function normalizeTraceSpan(span: TraceSpan): TraceSpan {
  const normalized = { ...span };
  if (!normalized.span_id && normalized.event_id) {
    normalized.span_id = normalized.event_id;
  }
  if (normalized.children) {
    normalized.children = normalized.children.map(normalizeTraceSpan);
  }
  return normalized;
}

/** Fields to request when listing transactions (root spans) from the spans dataset */
const TRANSACTION_FIELDS = [
  "trace",
  "id",
  "transaction",
  "timestamp",
  "span.duration",
  "project",
];

/**
 * Resolve the numeric project ID to send via the `project` query param.
 *
 * Prefers an explicit `projectId` from the caller; otherwise falls back to the
 * slug when it is itself all-digits (a numeric project ID passed as the slug).
 * Returns `undefined` when neither yields a numeric ID, signalling that the
 * caller should scope via `project:<slug>` search syntax instead.
 */
function resolveNumericProjectId(
  projectSlug: string,
  projectId: number | undefined,
): number | undefined {
  if (projectId !== undefined) {
    return projectId;
  }
  return isAllDigits(projectSlug) ? Number(projectSlug) : undefined;
}

type ListTransactionsOptions = {
  /** Search query using Sentry query syntax */
  query?: string | undefined;
  /** Maximum number of transactions to return */
  limit?: number;
  /** Sort order: "date" (newest first) or "duration" (slowest first) */
  sort?: "date" | "duration";
  /** Time period for transactions (e.g., "7d", "24h") */
  statsPeriod?: string;
  /** Pagination cursor to resume from a previous page */
  cursor?: string | undefined;
  /** Absolute start datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  start?: string;
  /** Absolute end datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  end?: string;
  /**
   * Numeric project ID. When provided, uses the `project` query param instead
   * of `project:<slug>` search syntax, avoiding "not actively selected" errors
   * (same class of bug as #1317 / #312).
   */
  projectId?: number | undefined;
};

/**
 * Fetch a single page of transactions from the Explore/Events endpoint.
 *
 * Internal helper used by {@link listTransactions} for both single-page and
 * multi-page (auto-paginating) fetches.
 */
async function fetchTransactionsPage(
  orgSlug: string,
  projectSlug: string,
  options: ListTransactionsOptions,
  perPage: number,
): Promise<PaginatedResponse<TransactionListItem[]>> {
  // Prefer the numeric `project=` param — `project:<slug>` in the search query
  // only matches projects that are actively selected (#1317).
  const numericProjectId = resolveNumericProjectId(
    projectSlug,
    options.projectId,
  );
  const projectFilter =
    numericProjectId === undefined ? `project:${projectSlug}` : "";
  const fullQuery = ["is_transaction:true", projectFilter, options.query]
    .filter(Boolean)
    .join(" ");

  const result = await listOrganizationEvents({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug },
    query: {
      ...omitUndefined({
        project:
          numericProjectId === undefined
            ? undefined
            : [String(numericProjectId)],
        statsPeriod:
          options.start || options.end
            ? undefined
            : (options.statsPeriod ?? "7d"),
        start: options.start,
        end: options.end,
        cursor: options.cursor,
      }),
      dataset: "spans",
      field: TRANSACTION_FIELDS,
      // Never empty: it always starts with `is_transaction:true`.
      query: fullQuery,
      per_page: perPage,
      sort: options.sort === "duration" ? "-span.duration" : "-timestamp",
    },
  });
  const page = unwrapPaginatedResult<unknown>(
    result,
    "Failed to list transactions",
  );
  const response: TransactionsResponse = validateResponse(
    TransactionsResponseSchema,
    page.data,
    `/organizations/${orgSlug}/events/`,
    page.response?.status ?? 0,
  );
  return paginatedResponse(response.data, page.nextCursor);
}

/**
 * List recent transactions for a project.
 * Uses the Explore/Events API with dataset=spans and an `is_transaction:true`
 * filter — transactions are root spans in EAP storage.
 *
 * Handles project slug vs numeric ID automatically:
 * - Numeric IDs (or `options.projectId`) are passed as the `project` parameter
 * - Slugs fall back to `project:{slug}` in the query string when no ID is known
 *
 * When `limit` exceeds {@link API_MAX_PER_PAGE}, transparently fetches multiple
 * pages using cursor-based pagination (bounded by {@link MAX_PAGINATION_PAGES}).
 *
 * @param orgSlug - Organization slug
 * @param projectSlug - Project slug or numeric ID
 * @param options - Query options (query, limit, sort, statsPeriod, cursor)
 * @returns Paginated response with transaction items and optional next cursor
 */
export async function listTransactions(
  orgSlug: string,
  projectSlug: string,
  options: ListTransactionsOptions = {},
): Promise<PaginatedResponse<TransactionListItem[]>> {
  return await paginate(options, (perPage, cursor) =>
    fetchTransactionsPage(
      orgSlug,
      projectSlug,
      { ...options, cursor },
      perPage,
    ),
  );
}

// Span listing

/** Fields to request from the spans API */
const SPAN_FIELDS = [
  "id",
  "parent_span",
  "span.op",
  "description",
  "span.duration",
  "timestamp",
  "project",
  "transaction",
  "trace",
];

/** Sort values for span listing: newest first or slowest first */
export type SpanSortValue = "date" | "duration";

type ListSpansOptions = {
  /** Search query using Sentry query syntax */
  query?: string | undefined;
  /** Maximum number of spans to return */
  limit?: number;
  /** Sort order */
  sort?: SpanSortValue;
  /** Time period for spans (e.g., "7d", "24h") */
  statsPeriod?: string;
  /** Pagination cursor to resume from a previous page */
  cursor?: string | undefined;
  /** Additional field names to request from the API beyond SPAN_FIELDS */
  extraFields?: string[] | undefined;
  /** Absolute start datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  start?: string;
  /** Absolute end datetime (ISO-8601). Mutually exclusive with statsPeriod. */
  end?: string;
  /** When true, search across all projects (sends project=-1). Used for trace mode. */
  allProjects?: boolean;
  /**
   * Numeric project ID. When provided (and not `allProjects`), uses the
   * `project` query param instead of `project:<slug>` search syntax, avoiding
   * "not actively selected" errors (same class of bug as #1317 / #312).
   */
  projectId?: number | undefined;
};

/**
 * Fetch a single page of spans from the Explore/Events endpoint.
 *
 * Internal helper used by {@link listSpans} for both single-page and
 * multi-page (auto-paginating) fetches.
 */
async function fetchSpansPage(
  orgSlug: string,
  projectSlug: string,
  options: ListSpansOptions,
  perPage: number,
): Promise<PaginatedResponse<SpanListItem[]>> {
  // Prefer the numeric `project=` param — `project:<slug>` in the search query
  // only matches projects that are actively selected (#1317).
  const numericProjectId = options.allProjects
    ? undefined
    : resolveNumericProjectId(projectSlug, options.projectId);
  const projectFilter =
    options.allProjects || numericProjectId !== undefined
      ? ""
      : `project:${projectSlug}`;
  const fullQuery = [projectFilter, options.query].filter(Boolean).join(" ");

  const fields = options.extraFields?.length
    ? [...SPAN_FIELDS, ...options.extraFields]
    : SPAN_FIELDS;

  let projectParam: string | undefined;
  if (options.allProjects) {
    projectParam = "-1";
  } else if (numericProjectId !== undefined) {
    projectParam = String(numericProjectId);
  }

  const result = await listOrganizationEvents({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug },
    query: {
      ...omitUndefined({
        project: projectParam === undefined ? undefined : [projectParam],
        // Omit an empty query: Sentry treats `query=` differently from no
        // query parameter.
        query: fullQuery || undefined,
        statsPeriod:
          options.start || options.end
            ? undefined
            : (options.statsPeriod ?? "7d"),
        start: options.start,
        end: options.end,
        cursor: options.cursor,
      }),
      dataset: "spans",
      field: fields,
      per_page: perPage,
      sort: options.sort === "duration" ? "-span.duration" : "-timestamp",
    },
  });
  const page = unwrapPaginatedResult<unknown>(result, "Failed to list spans");
  const response: SpansResponse = validateResponse(
    SpansResponseSchema,
    page.data,
    `/organizations/${orgSlug}/events/`,
    page.response?.status ?? 0,
  );
  return paginatedResponse(response.data, page.nextCursor);
}

/**
 * List spans using the EAP spans search endpoint.
 * Uses the Explore/Events API with dataset=spans.
 *
 * When `limit` exceeds {@link API_MAX_PER_PAGE}, transparently fetches multiple
 * pages using cursor-based pagination (bounded by {@link MAX_PAGINATION_PAGES}).
 *
 * @param orgSlug - Organization slug
 * @param projectSlug - Project slug or numeric ID
 * @param options - Query options (query, limit, sort, statsPeriod, cursor)
 * @returns Paginated response with span items and optional next cursor
 */
export async function listSpans(
  orgSlug: string,
  projectSlug: string,
  options: ListSpansOptions = {},
): Promise<PaginatedResponse<SpanListItem[]>> {
  return await paginate(options, (perPage, cursor) =>
    fetchSpansPage(orgSlug, projectSlug, { ...options, cursor }, perPage),
  );
}
