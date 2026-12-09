/**
 * Timeseries annotation reads.
 *
 * `GET /organizations/{org}/timeseries-annotations/` is public_experimental
 * but not yet in the OpenAPI catalog this CLI generates `@sentry/api` from, so
 * the call goes through `apiRequestToRegion`. Revisit once the route lands in
 * `@sentry/api`.
 * Omitting `annotationType` asks for every kind the organization returns.
 * This module does not invent rows.
 *
 * A request that sends `pageSize` reads a limited slice of stored annotations
 * and a limited slice of releases. Each response cursor is that source's last
 * included row, and its fields follow `sort` and `pin`. A missing cursor means
 * that source is finished. List pagination has one cursor, so the two source
 * cursors are packed into it and unpacked on the next request. `sort` and
 * `pin` are sent again with those cursors.
 * A request that sends none of `pageSize`, `annotationCursor`, or
 * `releaseCursor` still answers with one `cursor` and a `Link` header; a
 * cursor from that response stays on that path.
 */

import { array, looseObject, optional, string, union } from "valibot";

import { TimeseriesAnnotationSchema } from "../../types/timeseries-annotation.js";
import type { TimeseriesAnnotation } from "../../types/timeseries-annotation.js";
import { resolveOrgRegion } from "../region.js";

import {
  type PaginatedResponse,
  apiRequestToRegion,
  paginate,
  parseLinkHeader,
} from "./infrastructure.js";

/**
 * Prefix for the one list cursor that carries both source cursors.
 * The characters after it are percent-encoded and contain no raw `:`, so the
 * list paginator treats the string as an opaque server cursor.
 */
const SOURCE_CURSOR_PREFIX = "ann1~";

const TimeseriesAnnotationPageSchema = union([
  looseObject({
    data: array(TimeseriesAnnotationSchema),
    annotationCursor: optional(string()),
    releaseCursor: optional(string()),
  }),
  array(TimeseriesAnnotationSchema),
]);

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
   * Project slug or numeric id. Sent as `project`, which accepts either.
   * Omitted to list every project the token can access.
   */
  project?: string | undefined;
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

function packSourceCursors(
  annotationCursor: string | undefined,
  releaseCursor: string | undefined,
): string | undefined {
  if (!annotationCursor && !releaseCursor) {
    return undefined;
  }
  return `${SOURCE_CURSOR_PREFIX}${encodeURIComponent(annotationCursor ?? "")}~${encodeURIComponent(releaseCursor ?? "")}`;
}

function unpackSourceCursors(cursor: string): {
  annotationCursor?: string;
  releaseCursor?: string;
} {
  const body = cursor.slice(SOURCE_CURSOR_PREFIX.length);
  const splitAt = body.indexOf("~");
  if (splitAt < 0) {
    return {};
  }
  const annotationCursor = decodeURIComponent(body.slice(0, splitAt));
  const releaseCursor = decodeURIComponent(body.slice(splitAt + 1));
  return {
    ...(annotationCursor ? { annotationCursor } : {}),
    ...(releaseCursor ? { releaseCursor } : {}),
  };
}

async function fetchTimeseriesAnnotationPage(
  regionUrl: string,
  orgSlug: string,
  options: TimeseriesAnnotationListOptions,
  perPage: number,
  cursor: string | undefined,
): Promise<PaginatedResponse<TimeseriesAnnotation[]>> {
  const keyset =
    cursor === undefined || cursor.startsWith(SOURCE_CURSOR_PREFIX);
  const sources = cursor?.startsWith(SOURCE_CURSOR_PREFIX)
    ? unpackSourceCursors(cursor)
    : {};
  const { data, headers } = await apiRequestToRegion(
    regionUrl,
    `/organizations/${orgSlug}/timeseries-annotations/`,
    {
      params: {
        ...(keyset
          ? { pageSize: perPage, ...sources }
          : { per_page: perPage, cursor }),
        project: options.project,
        environment: repeated(options.environment),
        scope: repeated(options.scope),
        annotationType: repeated(options.annotationType),
        severity: repeated(options.severity),
        statsPeriod: options.statsPeriod,
        start: options.start,
        end: options.end,
        sort: options.sort,
        pin: options.pin ? "pinned" : undefined,
      },
      schema: TimeseriesAnnotationPageSchema,
    },
  );
  if (Array.isArray(data)) {
    const { nextCursor } = parseLinkHeader(headers.get("link") ?? null);
    return nextCursor === undefined ? { data } : { data, nextCursor };
  }
  const nextCursor = packSourceCursors(
    data.annotationCursor,
    data.releaseCursor,
  );
  return nextCursor === undefined
    ? { data: data.data }
    : { data: data.data, nextCursor };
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
  const regionUrl = await resolveOrgRegion(orgSlug);
  return await paginate(options, (perPage, cursor) =>
    fetchTimeseriesAnnotationPage(regionUrl, orgSlug, options, perPage, cursor),
  );
}
