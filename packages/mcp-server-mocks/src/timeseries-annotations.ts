/**
 * Deterministic `timeseries-annotations` responses, timed against the fixed
 * end of the `events-timeseries` series so they land on its charts. Rows
 * outside the requested window, or in a scope the request leaves out, are
 * dropped, and `per_page` caps the page newest first, as Sentry does.
 */
import { HttpResponse } from "msw";

const SERIES_END = Date.UTC(2025, 8, 11, 0, 0, 0);
const MINUTE = 60_000;
const UNIT_MS: Record<string, number> = {
  m: MINUTE,
  h: 60 * MINUTE,
  d: 24 * 60 * MINUTE,
  w: 7 * 24 * 60 * MINUTE,
};

/** Newest first. A release row has no scope, so every chart gets it. */
const ANNOTATIONS = [
  {
    minutesBeforeEnd: 19,
    scope: "global",
    annotationType: "feature_flag_change",
    title: "checkout-v2 enabled",
    description: "Rolled out to 100% of organizations.",
  },
  {
    minutesBeforeEnd: 8 * 60,
    scope: null,
    annotationType: "releases",
    title: "frontend@1.2.0",
    description: "",
  },
].map((row, index) => ({
  id: String(index + 1),
  organizationId: "4509106740723712",
  startTimestamp: new Date(
    SERIES_END - row.minutesBeforeEnd * MINUTE,
  ).toISOString(),
  endTimestamp: null,
  intervalType: "point",
  annotationType: row.annotationType,
  ...(row.scope ? { scope: row.scope } : {}),
  pinned: false,
  title: row.title,
  description: row.description,
  dateAdded: "2025-09-10T00:00:00.000Z",
}));

export function timeseriesAnnotationsResponse(request: Request): Response {
  const params = new URL(request.url).searchParams;
  const period = /^(\d+)([mhdw])$/.exec(params.get("statsPeriod") ?? "14d");
  const start = params.get("start");
  const end = params.get("end");
  const windowStart = start
    ? Date.parse(start)
    : SERIES_END -
      Number(period?.[1] ?? 14) * (UNIT_MS[period?.[2] ?? "d"] ?? 0);
  const windowEnd = end ? Date.parse(end) : SERIES_END;
  const scopes = params.getAll("scope");
  const rows = ANNOTATIONS.filter((row) => {
    const time = Date.parse(row.startTimestamp);
    return (
      time >= windowStart &&
      time <= windowEnd &&
      (!row.scope || scopes.length === 0 || scopes.includes(row.scope))
    );
  });
  const perPage = Number(params.get("per_page") ?? 100);
  return HttpResponse.json(rows.slice(0, perPage));
}
