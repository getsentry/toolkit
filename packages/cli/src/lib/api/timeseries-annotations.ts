/**
 * Timeseries annotations for the `explore --time-series` overlay.
 *
 * Calls the generated `listOrganizationTimeseriesAnnotations` operation and
 * keeps the four fields the overlay shows. Omitting `annotationType` asks for
 * every kind the organization returns, releases included.
 */

import { listOrganizationTimeseriesAnnotations } from "@sentry/api";
import { vListOrganizationTimeseriesAnnotationsResponse } from "@sentry/api/valibot";
import { array, type InferOutput, object } from "valibot";

import { omitUndefined } from "../omit-undefined.js";

import {
  getOrgSdkConfig,
  type PaginatedResponse,
  paginatedResponse,
  unwrapPaginatedResult,
  validateResponse,
} from "./infrastructure.js";

const row = vListOrganizationTimeseriesAnnotationsResponse.item.pipe[0].entries;

/** The fields of an annotation the overlay shows; `object` drops the rest. */
const TimeseriesAnnotationSchema = object({
  startTimestamp: row.startTimestamp,
  annotationType: row.annotationType,
  title: row.title,
  description: row.description,
});

/** One annotation on a time-series chart. */
export type TimeseriesAnnotation = InferOutput<
  typeof TimeseriesAnnotationSchema
>;

/** The window and filters of one overlay. Empty arrays are omitted. */
export type TimeseriesAnnotationListOptions = {
  limit: number;
  /**
   * Numeric project id. Omitted to list every project the token can access,
   * which still returns org-wide and globally scoped rows.
   */
  projectId?: number | undefined;
  environment?: readonly string[] | undefined;
  scope?: readonly string[] | undefined;
  statsPeriod?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
};

function repeated(values: readonly string[] | undefined): string[] | undefined {
  return values && values.length > 0 ? [...values] : undefined;
}

/**
 * List the newest annotations overlapping the window, newest first, so a
 * capped page drops the oldest ones.
 *
 * @param orgSlug - Organization slug
 * @param options - Window, project, and filters
 * @returns Up to `limit` rows, and a next cursor when more exist
 */
export async function listTimeseriesAnnotations(
  orgSlug: string,
  options: TimeseriesAnnotationListOptions,
): Promise<PaginatedResponse<TimeseriesAnnotation[]>> {
  const result = await listOrganizationTimeseriesAnnotations({
    ...getOrgSdkConfig(),
    path: { organization_id_or_slug: orgSlug },
    query: omitUndefined({
      per_page: options.limit,
      project:
        options.projectId !== undefined ? [options.projectId] : undefined,
      environment: repeated(options.environment),
      scope: repeated(options.scope),
      statsPeriod: options.statsPeriod,
      start: options.start,
      end: options.end,
      sort: "-timestamp" as const,
    }),
  });
  const page = unwrapPaginatedResult<unknown>(
    result,
    "Failed to list timeseries annotations",
  );
  const data = validateResponse(
    array(TimeseriesAnnotationSchema),
    page.data,
    `/organizations/${orgSlug}/timeseries-annotations/`,
    page.response?.status ?? 0,
  );
  return paginatedResponse(data, page.nextCursor);
}
