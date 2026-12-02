/**
 * Replay → rrweb conversion
 *
 * Turns Sentry's recording-segments response into the flat event array that
 * rrweb-player and rrvideo consume.
 */

import type { ListProjectReplayRecordingSegmentsResponse } from "@sentry/api";

type ReplayRecordingSegments = ListProjectReplayRecordingSegmentsResponse;

/** One recorded event: an rrweb event or a Sentry custom (type 5) event. */
export type RRWebEvent = ReplayRecordingSegments[number][number];

/**
 * Flatten recording segments into a single time-ordered rrweb event array.
 *
 * Events are saved as the server returned them, including Sentry's custom
 * events. The only edit is converting second-resolution timestamps to
 * milliseconds, without which the array can't be ordered.
 */
export function toRRWebEvents(segments: ReplayRecordingSegments): RRWebEvent[] {
  const events = segments.flat().map(normalizeTimestamp);

  // Segments are ordered, but Sentry's custom events are appended to each
  // segment out of order. Array.prototype.sort is stable, so rrweb events
  // sharing a timestamp keep their recorded order.
  events.sort((a, b) => timestampOf(a) - timestampOf(b));

  return events;
}

/** Whether the events include a full DOM snapshot, which playback requires. */
export function hasFullSnapshot(events: RRWebEvent[]): boolean {
  return events.some((event) => event["type"] === EVENT_TYPE_FULL_SNAPSHOT);
}

/** Recording length in milliseconds, from the first to the last event with a finite timestamp. */
export function rrwebDurationMs(events: RRWebEvent[]): number {
  let first: number | undefined;
  let last: number | undefined;
  for (const event of events) {
    const ts = finiteTimestampOf(event);
    if (ts !== undefined) {
      first ??= ts;
      last = ts;
    }
  }
  if (first === undefined || last === undefined) {
    return 0;
  }
  const delta = last - first;
  return Number.isFinite(delta) && delta > 0 ? delta : 0;
}

/**
 * Sentry's `performanceSpan` custom events carry timestamps in seconds, rrweb
 * events in milliseconds. A seconds value mixed in makes the player think the
 * recording starts in 1970.
 */
function normalizeTimestamp(event: RRWebEvent): RRWebEvent {
  const { timestamp } = event;
  return typeof timestamp === "number" &&
    Number.isFinite(timestamp) &&
    timestamp > 0 &&
    timestamp < SECONDS_THRESHOLD
    ? { ...event, timestamp: Math.round(timestamp * 1000) }
    : event;
}

function finiteTimestampOf(event: RRWebEvent): number | undefined {
  const ts = event["timestamp"];
  return typeof ts === "number" && Number.isFinite(ts) ? ts : undefined;
}

function timestampOf(event: RRWebEvent): number {
  return finiteTimestampOf(event) ?? 0;
}

const EVENT_TYPE_FULL_SNAPSHOT = 2;
/** Anything below this is seconds-since-epoch, not milliseconds (1e11 ms = 1973). */
const SECONDS_THRESHOLD = 1e11;
