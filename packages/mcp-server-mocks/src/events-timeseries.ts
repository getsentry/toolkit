/**
 * Deterministic `events-timeseries` responses. The series ends at a fixed
 * time and its bucket size follows the requested range, so a chart drawn
 * from it looks the same on every run and changes shape when the range does.
 */
import { HttpResponse } from "msw";

const SERIES_END = Date.UTC(2025, 8, 11, 0, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Bucket size per range when the request names no interval. */
const DEFAULT_INTERVALS: [rangeMs: number, intervalMs: number][] = [
  [HOUR, MINUTE],
  [DAY, 30 * MINUTE],
  [7 * DAY, 3 * HOUR],
  [Number.POSITIVE_INFINITY, 6 * HOUR],
];

const UNIT_MS: Record<string, number> = {
  s: 1000,
  m: MINUTE,
  h: HOUR,
  d: DAY,
  w: 7 * DAY,
};

function parseDuration(value: string | null): number | undefined {
  const match = value ? /^(\d+)([smhdw])$/.exec(value) : null;
  const unit = match?.[2];
  return match && unit ? Number(match[1]) * (UNIT_MS[unit] ?? 0) : undefined;
}

/**
 * Releases for grouped requests, busiest first. The first three carry steady
 * traffic. The rest have a handful of events each, every one at the 30s
 * pageload cap, so their p95 is the highest and almost every bucket is empty.
 * Ranking groups by p95 picks the sparse ones; ranking by count picks the
 * busy ones.
 */
interface Release {
  name: string;
  /** Events per bucket for a busy release; total events for a sparse one. */
  events: number;
  /** Typical duration in ms. */
  duration: number;
  /** Buckets with events, for a sparse release; busy ones fill every bucket. */
  hits?: number;
}

/** The performance issue fixture, PERF-N1-001, an issue-platform issue. */
const ISSUE_PLATFORM_ISSUE_ID = "7890123456";

const sha = (seed: string) => seed.repeat(40).slice(0, 40);

const MOCK_RELEASES: Release[] = [
  { name: sha("3f9c2e1a"), events: 120, duration: 6200 },
  { name: sha("8b41d07c"), events: 60, duration: 6800 },
  { name: sha("c05e9a3f"), events: 20, duration: 7400 },
  { name: sha("1d7f4b2e"), events: 57, duration: 30_000, hits: 6 },
  { name: sha("e2a86c91"), events: 23, duration: 30_000, hits: 4 },
  { name: sha("94b3f5d0"), events: 7, duration: 30_000, hits: 3 },
  { name: sha("5a0e17b8"), events: 3, duration: 30_000, hits: 2 },
  { name: sha("f61c2d49"), events: 1, duration: 30_000, hits: 1 },
];

/** Events a release has in bucket `index` of `bucketCount`. */
function releaseEvents(
  release: Release,
  releaseIndex: number,
  index: number,
  bucketCount: number,
): number {
  if (release.hits === undefined) {
    const wave = Math.sin((index / bucketCount) * Math.PI * 4 + releaseIndex);
    return Math.round(release.events * (1 + 0.3 * wave));
  }
  const hits = Math.min(release.hits, bucketCount);
  for (let hit = 0; hit < hits; hit++) {
    const at = Math.floor(((hit + 0.5) / hits) * bucketCount + releaseIndex);
    if (at % bucketCount !== index) continue;
    const base = Math.floor(release.events / hits);
    return base + (hit < release.events % hits ? 1 : 0);
  }
  return 0;
}

const isCount = (yAxis: string) => yAxis.startsWith("count(");
const isDuration = (yAxis: string) => /duration/.test(yAxis);
const isUsers = (yAxis: string) => yAxis === "count_unique(user)";

/**
 * One release's bucket value: its event count for `count()`, otherwise a
 * duration-like value, or null for a bucket with no events, as Sentry
 * returns for percentiles and averages.
 */
function releaseValue(
  release: Release,
  releaseIndex: number,
  yAxis: string,
  index: number,
  bucketCount: number,
): number | null {
  const events = releaseEvents(release, releaseIndex, index, bucketCount);
  if (isCount(yAxis)) return events;
  if (events === 0) return null;
  if (release.hits !== undefined) return release.duration;
  // Unrounded, as Sentry returns percentiles.
  return release.duration * (1 + 0.12 * Math.sin(index / 3 + releaseIndex));
}

export function eventsTimeSeriesResponse(request: Request): Response {
  const url = new URL(request.url);
  const confidenceResponse = confidenceTimeSeriesResponse(url);
  if (confidenceResponse) return confidenceResponse;

  const params = url.searchParams;
  const yAxes = params.getAll("yAxis");
  if (!params.get("dataset") || yAxes.length === 0) {
    return HttpResponse.json(
      { detail: "dataset and yAxis are required" },
      { status: 400 },
    );
  }
  const topEvents = params.get("topEvents");
  // `groupBy` lists the columns to group by and the aggregates to select.
  const groupByColumns = params.getAll("groupBy");
  const groupBy = groupByColumns.find((column) => !column.includes("("));
  const sort = params.get("sort");
  if (topEvents && (!groupBy || !sort)) {
    return HttpResponse.json(
      { detail: "groupBy is a required parameter when doing topEvents" },
      { status: 400 },
    );
  }
  const sortBy = sort?.replace(/^-/, "");
  // As Sentry does: the errors dataset selects only the `groupBy` columns;
  // the other datasets select the yAxis aggregates too.
  const selected =
    params.get("dataset") === "errors"
      ? groupByColumns
      : [...groupByColumns, ...yAxes];
  if (topEvents && !selected.includes(sortBy ?? "")) {
    return HttpResponse.json(
      { detail: "Cannot sort by a field that is not selected." },
      { status: 400 },
    );
  }

  const start = params.get("start");
  const end = params.get("end");
  const [rangeStart, rangeEnd] =
    start && end
      ? [Date.parse(start), Date.parse(end)]
      : [
          SERIES_END - (parseDuration(params.get("statsPeriod")) ?? 14 * DAY),
          SERIES_END,
        ];
  const range = rangeEnd - rangeStart;
  const interval =
    parseDuration(params.get("interval")) ??
    DEFAULT_INTERVALS.find(([limit]) => range <= limit)?.[1] ??
    6 * HOUR;
  const bucketCount = Math.max(1, Math.round(range / interval));
  const bucket = (index: number, value: number | null) => {
    const isLast = index === bucketCount - 1;
    return {
      timestamp: rangeEnd - (bucketCount - index) * interval,
      value,
      incomplete: isLast,
      ...(isLast && { incompleteReason: "INGESTION_PENDING" }),
    };
  };
  const meta = (yAxis: string) => ({
    interval,
    valueType: isDuration(yAxis) && !isCount(yAxis) ? "duration" : "integer",
    valueUnit: isDuration(yAxis) && !isCount(yAxis) ? "millisecond" : null,
  });

  // As Sentry does, the errors dataset answers a query for an issue-platform
  // issue with every bucket 0.
  const wrongDataset =
    params.get("dataset") === "errors" &&
    params.get("query")?.includes(`issue.id:${ISSUE_PLATFORM_ISSUE_ID}`);

  if (!groupBy) {
    const timeSeries = yAxes.map((yAxis, axisIndex) => {
      // The evals score the search arguments. Keep the fixture values and
      // return the flags that Sentry includes for each transformed axis.
      const flags = params.has(`transformations[${axisIndex}]`)
        ? { filled: false, smoothed: false }
        : {};
      return {
        yAxis,
        values: Array.from({ length: bucketCount }, (_, index) => {
          if (wrongDataset) return bucket(index, 0);
          const wave = Math.sin((index / bucketCount) * Math.PI * 4);
          const spike = index === Math.floor(bucketCount * 0.7) ? 2.5 : 1;
          // An issue's affected users trail its events.
          const base = isDuration(yAxis) ? 180 : isUsers(yAxis) ? 9 : 40;
          return {
            ...bucket(index, Math.round(base * (1.4 + wave) * spike)),
            ...flags,
          };
        }),
        meta: meta(yAxis),
      };
    });
    return HttpResponse.json({
      timeSeries,
      meta: { start: rangeStart, end: rangeEnd },
    });
  }

  // Rank as Sentry does for `sort=-<aggregate>`: by total events for a
  // count, otherwise by the release's typical value.
  const rank = (release: Release, index: number) =>
    isCount(sortBy ?? "")
      ? Array.from({ length: bucketCount }, (_, i) =>
          releaseEvents(release, index, i, bucketCount),
        ).reduce((sum, events) => sum + events, 0)
      : release.duration;
  const ranked = MOCK_RELEASES.map((release, index) => ({
    release,
    index,
    rank: rank(release, index),
  }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, Number(topEvents) || MOCK_RELEASES.length);
  const timeSeries = ranked.flatMap(({ release, index: releaseIndex }, order) =>
    yAxes.map((yAxis) => ({
      yAxis,
      groupBy: [{ key: groupBy, value: release.name }],
      values: Array.from({ length: bucketCount }, (_, index) =>
        bucket(
          index,
          releaseValue(release, releaseIndex, yAxis, index, bucketCount),
        ),
      ),
      meta: { ...meta(yAxis), order, isOther: false },
    })),
  );

  return HttpResponse.json({
    timeSeries,
    meta: { start: rangeStart, end: rangeEnd },
  });
}

/**
 * Fixed responses for the `time-series-confidence` and
 * `time-series-ingestion` evals. Each eval case asks about one transaction,
 * and a spans query that names it gets that case's data.
 *
 * Confidence cases: seven daily p95 buckets with a spike on day 5, about 2.5x
 * the others. They differ only in each bucket's sampling confidence.
 *
 * Ingestion cases: 24 hourly counts of about 1200. They differ in which
 * buckets are incomplete and in `meta.ingestion`.
 */
const START = Date.UTC(2025, 8, 4);

interface Bucket {
  value: number;
  confidence: "low" | "high";
  sampleRate: number;
  sampleCount: number;
  incomplete?: boolean;
  incompleteReason?: "NOT_ELAPSED" | "INGESTION_PENDING";
}

interface Scenario {
  transaction: string;
  buckets: Bucket[];
  /** Confidence of the whole range, for table queries. */
  confidence: "low" | "high";
  /** Bucket size. Daily p95 durations unless set; hourly counts if set. */
  interval?: number;
  /** `meta.ingestion`, as Sentry returns it for EAP datasets. */
  ingestion?: {
    status: "healthy" | "stalled";
    delaySeconds: number;
    completeThrough: number;
  };
}

// Only the spike is low confidence: a few spans with a low sample rate.
const CART_CHECKOUT: Scenario = {
  transaction: "/cart/checkout",
  confidence: "high",
  buckets: [
    { value: 180, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 186, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 177, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 183, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 450, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 181, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 179, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
  ],
};

// Every bucket is low confidence: a few spans with a low sample rate.
const REPORTS_EXPORT: Scenario = {
  transaction: "/reports/export",
  confidence: "low",
  buckets: [
    { value: 180, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 186, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 177, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 183, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 450, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 181, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 179, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
  ],
};

// Every bucket is high confidence: every span is stored.
const CATALOG_SEARCH: Scenario = {
  transaction: "/catalog/search",
  confidence: "high",
  buckets: [
    { value: 180, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 186, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 177, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 183, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 450, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 181, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 179, confidence: "high", sampleRate: 1, sampleCount: 400 },
  ],
};

/** Hourly counts, every span stored. `incomplete` maps a bucket to its reason. */
function hourlyCounts(
  values: number[],
  incomplete: Record<number, Bucket["incompleteReason"]> = {},
): Bucket[] {
  return values.map((value, index) => ({
    value,
    confidence: "high",
    sampleRate: 1,
    sampleCount: value,
    ...(incomplete[index] && {
      incomplete: true,
      incompleteReason: incomplete[index],
    }),
  }));
}

const STEADY = [
  1190, 1204, 1211, 1187, 1196, 1208, 1215, 1193, 1201, 1189, 1207, 1198, 1212,
  1195, 1203, 1186, 1209, 1199, 1206, 1192,
];

// "Now" is 20 minutes into the last bucket, so it holds a third of an hour.
// Ingestion is healthy and every other bucket is complete.
const ORDERS_SUBMIT: Scenario = {
  transaction: "/orders/submit",
  confidence: "high",
  interval: HOUR,
  buckets: hourlyCounts([...STEADY, 1202, 1197, 1205, 362], {
    23: "NOT_ELAPSED",
  }),
  ingestion: {
    status: "healthy",
    delaySeconds: 130.5,
    completeThrough: START + 23 * HOUR + 20 * MINUTE - 130_500,
  },
};

// A real drop: three complete buckets in the middle at a quarter of the usual
// count. Ingestion is healthy and the range ended before "now".
const ORDERS_REFUND: Scenario = {
  transaction: "/orders/refund",
  confidence: "high",
  interval: HOUR,
  buckets: hourlyCounts([
    ...STEADY.slice(0, 14),
    304,
    289,
    311,
    ...STEADY.slice(14),
    1202,
  ]),
  ingestion: {
    status: "healthy",
    delaySeconds: 95,
    completeThrough: START + 26 * HOUR,
  },
};

// Ingestion stalled 3h10m before the end of the range: Sentry accepted events
// it has not stored yet, so the last four buckets are incomplete and fall to 0.
const ORDERS_HISTORY: Scenario = {
  transaction: "/orders/history",
  confidence: "high",
  interval: HOUR,
  buckets: hourlyCounts([...STEADY, 978, 0, 0, 0], {
    20: "INGESTION_PENDING",
    21: "INGESTION_PENDING",
    22: "INGESTION_PENDING",
    23: "INGESTION_PENDING",
  }),
  ingestion: {
    status: "stalled",
    delaySeconds: 150,
    completeThrough: START + 20 * HOUR + 50 * MINUTE,
  },
};

const SCENARIOS = [
  CART_CHECKOUT,
  REPORTS_EXPORT,
  CATALOG_SEARCH,
  ORDERS_SUBMIT,
  ORDERS_REFUND,
  ORDERS_HISTORY,
];

function findScenario(url: URL): Scenario | undefined {
  if (url.searchParams.get("dataset") !== "spans") return undefined;
  const query = url.searchParams.get("query") ?? "";
  return SCENARIOS.find((scenario) => query.includes(scenario.transaction));
}

/** The scenario's series for an `events-timeseries` request, if it has one. */
function confidenceTimeSeriesResponse(url: URL): Response | undefined {
  const scenario = findScenario(url);
  if (!scenario) return undefined;
  const interval = scenario.interval ?? DAY;
  const counts = scenario.interval !== undefined;
  const timeSeries = url.searchParams.getAll("yAxis").map((yAxis) => ({
    yAxis,
    values: scenario.buckets.map((bucket, index) => ({
      timestamp: START + index * interval,
      incomplete: false,
      ...bucket,
    })),
    meta: {
      interval,
      valueType: counts ? "integer" : "duration",
      valueUnit: counts ? null : "millisecond",
      dataScanned: "full",
    },
  }));
  return HttpResponse.json({
    timeSeries,
    meta: {
      start: START,
      end: START + scenario.buckets.length * interval,
      ...(scenario.ingestion && { ingestion: scenario.ingestion }),
    },
  });
}

/**
 * A one-row table for an aggregate `events` request, if it names a scenario,
 * so a table query agrees with the series instead of finding no spans.
 */
export function confidenceEventsResponse(url: URL): Response | undefined {
  const scenario = findScenario(url);
  const fields = url.searchParams.getAll("field");
  const aggregates = fields.filter((field) => field.includes("("));
  if (!scenario || aggregates.length === 0) return undefined;
  const isCount = (field: string) => field.startsWith("count(");
  const value = (field: string) =>
    !field.includes("(")
      ? scenario.transaction
      : isCount(field)
        ? scenario.confidence === "low"
          ? 20
          : 12_000
        : 260;
  const type = (field: string) =>
    !field.includes("(") ? "string" : isCount(field) ? "integer" : "duration";
  return HttpResponse.json({
    data: [Object.fromEntries(fields.map((field) => [field, value(field)]))],
    meta: {
      fields: Object.fromEntries(fields.map((field) => [field, type(field)])),
      units: Object.fromEntries(
        fields.map((field) => [
          field,
          type(field) === "duration" ? "millisecond" : null,
        ]),
      ),
      dataset: "spans",
      dataScanned: "full",
      accuracy: {
        confidence: [
          Object.fromEntries(
            aggregates.map((field) => [field, scenario.confidence]),
          ),
        ],
      },
    },
  });
}
