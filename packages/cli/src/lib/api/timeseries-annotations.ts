/**
 * Timeseries annotation reads.
 *
 * `GET /organizations/{org}/timeseries-annotations/` is public_experimental and
 * in `@sentry/api`, so the call goes through the generated
 * `listOrganizationTimeseriesAnnotations` operation. Omitting `annotationType`
 * asks for every kind the organization returns, releases included. This module
 * does not invent rows.
 */

import { listOrganizationTimeseriesAnnotations } from "@sentry/api";
import { array } from "valibot";

import { TimeseriesAnnotationSchema } from "../../types/timeseries-annotation.js";
import type { TimeseriesAnnotation } from "../../types/timeseries-annotation.js";
import { omitUndefined } from "../omit-undefined.js";

import {
  getOrgSdkConfig,
  type PaginatedResponse,
  paginatedResponse,
  unwrapPaginatedResult,
  validateResponse,
} from "./infrastructure.js";

const TimeseriesAnnotationListSchema = array(TimeseriesAnnotationSchema);

/** `sort` values the list endpoint accepts. */
export type TimeseriesAnnotationSort =
  | "timestamp"
  | "-timestamp"
  | "annotationType"
  | "-annotationType";

/** Filters for one annotation list. Empty arrays are omitted. */
export type TimeseriesAnnotationListOptions = {
  limit?: number | undefined;
  cursor?: string | undefined;
  /** Omitted for the default, `timestamp` (oldest first). */
  sort?: TimeseriesAnnotationSort | undefined;
  /** Sends `pin=pinned` so pinned rows lead. Omitted leaves order alone. */
  pin?: boolean | undefined;
  /**
   * Numeric project id. Omitted to list every project the token can access,
   * which still returns org-wide and globally scoped rows.
   */
  projectId?: number | undefined;
  environment?: readonly string[] | undefined;
  scope?: readonly string[] | undefined;
  annotationType?: readonly string[] | undefined;
  severity?: readonly string[] | undefined;
  statsPeriod?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
};

function repeated(values: readonly string[] | undefined): string[] | undefined {
  return values && values.length > 0 ? [...values] : undefined;
}

/**
 * List timeseries annotations overlapping the requested window.
 *
 * @param orgSlug - Organization slug
 * @param options - Window, project, and filters
 * @returns One page of rows, up to `limit`, and a next cursor
 */
export async function listTimeseriesAnnotations(
  orgSlug: string,
  options: TimeseriesAnnotationListOptions = {},
): Promise<PaginatedResponse<TimeseriesAnnotation[]>> {
  const result = await listOrganizationTimeseriesAnnotations({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug },
    query: omitUndefined({
      per_page: options.limit,
      cursor: options.cursor,
      project:
        options.projectId !== undefined ? [options.projectId] : undefined,
      environment: repeated(options.environment),
      scope: repeated(options.scope),
      annotationType: repeated(options.annotationType),
      severity: repeated(options.severity),
      statsPeriod: options.statsPeriod,
      start: options.start,
      end: options.end,
      sort: options.sort,
      pin: options.pin ? ("pinned" as const) : undefined,
    }),
  });
  const page = unwrapPaginatedResult<unknown>(
    result,
    "Failed to list timeseries annotations",
  );
  const data = validateResponse(
    TimeseriesAnnotationListSchema,
    page.data,
    `/organizations/${orgSlug}/timeseries-annotations/`,
    page.response?.status ?? 0,
  );
  return paginatedResponse(data, page.nextCursor);
}
