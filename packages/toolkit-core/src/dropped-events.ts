/**
 * Summaries of Sentry's `events-dropped` response, shared by the CLI and the
 * MCP server: how much of a window's volume Sentry dropped unintentionally
 * (quota, rate limits, abuse) rather than by configuration (sampling, filters).
 */

/** Minimum unintentional share of accepted plus dropped volume worth noting. */
const MATERIAL_DROP_SHARE = 0.05;

export type DashboardDroppedEventsDataset =
  | "errors"
  | "spans"
  | "logs"
  | "tracemetrics";

const WIDGET_TYPE_TO_DROPPED_EVENTS_DATASET: ReadonlyMap<
  string,
  DashboardDroppedEventsDataset
> = new Map([
  ["error-events", "errors"],
  ["spans", "spans"],
  ["logs", "logs"],
  ["tracemetrics", "tracemetrics"],
]);

const DROPPED_EVENTS_DISPLAY_TYPES = new Set(["line", "area", "bar", "top_n"]);

/**
 * The distinct `events-dropped` datasets behind a dashboard's time-series
 * widgets, in widget order. Other widgets have no dropped data to show.
 */
export function dashboardDroppedEventsDatasets(
  widgets: readonly {
    widgetType?: string | null | undefined;
    displayType?: string | null | undefined;
  }[],
): DashboardDroppedEventsDataset[] {
  const datasets = new Set<DashboardDroppedEventsDataset>();
  for (const { widgetType, displayType } of widgets) {
    const dataset = widgetType
      ? WIDGET_TYPE_TO_DROPPED_EVENTS_DATASET.get(widgetType)
      : undefined;
    if (
      dataset &&
      displayType &&
      DROPPED_EVENTS_DISPLAY_TYPES.has(displayType)
    ) {
      datasets.add(dataset);
    }
  }
  return [...datasets];
}

interface DroppedEventsBucket {
  outcome: string;
  reason: string;
  start: number;
  count: number;
  tags?: readonly string[] | undefined;
}

/** Unintentional drops over a window, when they are material. */
export interface DroppedEventsSummary {
  /** Events Sentry dropped unintentionally over the window. */
  totalDropped: number;
  /** Dropped share of accepted plus dropped volume, from 0 to 1. */
  share: number;
  /** Up to three drop reasons, highest volume first. */
  dominantReasons: string[];
}

function isUnintentional(bucket: DroppedEventsBucket): boolean {
  return !(bucket.tags ?? []).includes("intentional");
}

function positiveCount(count: number): number {
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function sumCount(buckets: readonly { count: number }[]): number {
  return buckets.reduce((total, b) => total + positiveCount(b.count), 0);
}

/**
 * Summarize unintentional drops, or return `null` when they are below
 * {@link MATERIAL_DROP_SHARE} of the window's volume.
 */
export function summarizeDroppedEvents({
  droppedEvents,
  acceptedEvents,
}: {
  droppedEvents: readonly DroppedEventsBucket[];
  acceptedEvents: readonly DroppedEventsBucket[];
}): DroppedEventsSummary | null {
  const dropped = droppedEvents.filter(isUnintentional);
  const totalDropped = sumCount(dropped);
  if (totalDropped <= 0) {
    return null;
  }

  const totalAccepted = sumCount(acceptedEvents);
  const denom = totalDropped + totalAccepted;
  const share = denom > 0 ? totalDropped / denom : 0;
  if (share < MATERIAL_DROP_SHARE) {
    return null;
  }

  const byReason = new Map<string, number>();
  for (const b of dropped) {
    const count = positiveCount(b.count);
    if (count > 0) {
      byReason.set(b.reason, (byReason.get(b.reason) ?? 0) + count);
    }
  }
  const dominantReasons = [...byReason.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([reason]) => reason);

  return { totalDropped, share, dominantReasons };
}
