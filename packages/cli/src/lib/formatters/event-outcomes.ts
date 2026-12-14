import type {
  ListOrganizationEventsDroppedData,
  ListOrganizationEventsDroppedResponse,
} from "@sentry/api";
import type { EventOutcomeRow } from "../../output-schemas/event.js";
import { bold } from "./colors.js";
import { colorTag } from "./markdown.js";
import { fmtCount } from "./numbers.js";
import { sparkline } from "./sparkline.js";
import { type Column, formatTable } from "./table.js";

export type { EventOutcomeRow };

/** Outcome (and reason) Sentry reports for accepted volume. */
export const ACCEPTED_OUTCOME = "accepted";

/** The outcomes of dropped events, which `events-dropped` can filter by. */
export const DROP_OUTCOMES = [
  "rate_limited",
  "filtered",
  "invalid",
  "abuse",
  "client_discard",
  "cardinality_limited",
] as const satisfies readonly NonNullable<
  ListOrganizationEventsDroppedData["query"]["outcome"]
>[];

/** Human-readable label for an outcome code. */
function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case ACCEPTED_OUTCOME:
      return "Accepted";
    case "client_discard":
      return "Client Discard";
    case "filtered":
      return "Inbound Filter";
    case "invalid":
      return "Invalid or Malformed";
    case "rate_limited":
      return "Rate Limited";
    case "abuse":
      return "Abuse Limit";
    case "cardinality_limited":
      return "Cardinality Limit";
    default:
      return outcome;
  }
}

function shareRatio(events: number, total: number): number {
  return total === 0 ? 0 : events / total;
}

type Bucket = ListOrganizationEventsDroppedResponse["droppedEvents"][number];

type Buckets = Array<Omit<Bucket, "tags"> & Partial<Pick<Bucket, "tags">>>;

type SeriesPoint = NonNullable<EventOutcomeRow["series"]>[number];

function sumCounts(buckets: Buckets): number {
  return buckets.reduce((sum, bucket) => sum + bucket.count, 0);
}

/**
 * Every bucket of the queried range, oldest first. Outcomes aligns buckets
 * to whole intervals in UTC, so the first starts at or before `meta.start`.
 * Starts of returned buckets are kept too, in case Sentry aligned otherwise.
 */
function bucketGrid(
  meta: ListOrganizationEventsDroppedResponse["meta"],
  buckets: Buckets,
): SeriesPoint[] {
  const { interval } = meta;
  const starts = new Set(buckets.map((bucket) => bucket.start));
  if (interval > 0) {
    for (
      let start = Math.floor(meta.start / interval) * interval;
      start < meta.end;
      start += interval
    ) {
      starts.add(start);
    }
  }
  return [...starts]
    .sort((a, b) => a - b)
    .map((start) => ({ start, end: start + interval, count: 0 }));
}

/**
 * Collapse buckets into one row per (outcome, reason), sorted by outcome volume
 * then reason volume within each outcome. With a bucket grid, each row also
 * gets its volume per bucket.
 */
function collapseBuckets(
  buckets: Buckets,
  total: number,
  grid: SeriesPoint[] | undefined,
): EventOutcomeRow[] {
  const byOutcome = new Map<
    string,
    Map<
      string,
      {
        events: number;
        category: string;
        tags: string[];
        /** Events by bucket start */
        byStart: Map<number, number>;
      }
    >
  >();
  for (const bucket of buckets) {
    const reasons = byOutcome.get(bucket.outcome) ?? new Map();
    byOutcome.set(bucket.outcome, reasons);
    let slice = reasons.get(bucket.reason);
    if (slice) {
      slice.events += bucket.count;
    } else {
      // Tags are per (outcome, reason), stable across a reason's buckets, so
      // take them from the first bucket seen. Sentry added them in
      // getsentry/sentry#127850; older self-hosted servers omit them.
      slice = {
        events: bucket.count,
        category: bucket.category,
        tags: bucket.tags ?? [],
        byStart: new Map(),
      };
      reasons.set(bucket.reason, slice);
    }
    slice.byStart.set(
      bucket.start,
      (slice.byStart.get(bucket.start) ?? 0) + bucket.count,
    );
  }

  return [...byOutcome.entries()]
    .map(([outcome, reasons]) => {
      const rows: EventOutcomeRow[] = [...reasons.entries()]
        .map(([reason, r]) => ({
          outcome,
          label: outcomeLabel(outcome),
          reason,
          category: r.category,
          events: r.events,
          share: shareRatio(r.events, total),
          tags: r.tags,
          ...(grid && {
            series: grid.map((point) => ({
              ...point,
              count: r.byStart.get(point.start) ?? 0,
            })),
          }),
        }))
        .sort((a, b) => b.events - a.events);
      const events = rows.reduce((sum, row) => sum + row.events, 0);
      return { events, rows };
    })
    .sort((a, b) => b.events - a.events)
    .flatMap((outcome) => outcome.rows);
}

/**
 * Collapse the bucketed API response into flat rows: the accepted volume first
 * (Sentry reports it as outcome and reason `accepted`), then one row per drop
 * (outcome, reason). Share is each slice's fraction of total volume (dropped +
 * accepted), matching the Explore flyout.
 *
 * @param options.series - Also give each row its volume per bucket
 */
export function summarizeEventOutcomes(
  response: ListOrganizationEventsDroppedResponse,
  options: { series?: boolean } = {},
): EventOutcomeRow[] {
  const total =
    sumCounts(response.droppedEvents) + sumCounts(response.acceptedEvents);
  const grid = options.series
    ? bucketGrid(response.meta, [
        ...response.acceptedEvents,
        ...response.droppedEvents,
      ])
    : undefined;
  return [
    ...collapseBuckets(response.acceptedEvents, total, grid),
    ...collapseBuckets(response.droppedEvents, total, grid),
  ];
}

function formatShare(ratio: number): string {
  if (ratio > 0 && ratio < 0.0001) {
    return "<0.01%";
  }
  return `${(ratio * 100).toFixed(2)}%`;
}

function formatTags(tags: string[]): string {
  return tags.length > 0 ? tags.join(", ") : "—";
}

/** Sparkline of a row's volume per bucket, or empty without a series. */
function formatTrend(row: EventOutcomeRow): string {
  return row.series ? sparkline(row.series.map((point) => point.count)) : "";
}

const REASON_COLUMNS: Column<EventOutcomeRow>[] = [
  { header: "Reason", value: (row) => row.reason },
  { header: "Category", value: (row) => row.category },
  { header: "Dropped", value: (row) => fmtCount(row.events), align: "right" },
  { header: "Share", value: (row) => formatShare(row.share), align: "right" },
  { header: "Tags", value: (row) => formatTags(row.tags) },
];

const TREND_COLUMN: Column<EventOutcomeRow> = {
  header: "Trend",
  value: (row) => colorTag("muted", formatTrend(row)),
};

/**
 * Render one block per outcome. Accepted volume is a single header line; each
 * drop outcome gets a header line plus a reason table. Rows arrive grouped by
 * outcome (contiguous), so split on outcome change rather than re-grouping.
 * Rows with a series (`--time-series`) also get a sparkline of it.
 * Empty input yields an empty string — the command prints a hint instead.
 */
export function formatEventOutcomes(rows: EventOutcomeRow[]): string {
  if (rows.length === 0) {
    return "";
  }
  const sections: Array<{
    outcome: string;
    label: string;
    rows: EventOutcomeRow[];
  }> = [];
  for (const row of rows) {
    const last = sections.at(-1);
    if (last && last.outcome === row.outcome) {
      last.rows.push(row);
    } else {
      sections.push({ outcome: row.outcome, label: row.label, rows: [row] });
    }
  }
  const columns = rows.some((row) => row.series)
    ? [...REASON_COLUMNS, TREND_COLUMN]
    : REASON_COLUMNS;
  return sections
    .map(({ outcome, label, rows: section }) => {
      const events = section.reduce((sum, row) => sum + row.events, 0);
      const share = formatShare(
        section.reduce((sum, row) => sum + row.share, 0),
      );
      if (outcome === ACCEPTED_OUTCOME) {
        const trend = section[0] ? formatTrend(section[0]) : "";
        const line = bold(`${label}: ${fmtCount(events)} (${share})`);
        return trend ? `${line}  ${trend}` : line;
      }
      const header = bold(`${label}: ${fmtCount(events)} dropped (${share})`);
      return `${header}\n${formatTable(section, columns)}`;
    })
    .join("\n\n");
}
