// Pages an agent transcript by a character budget, so one call cannot fill a
// debugging agent's context. Pages are cut the same way on every call, from the
// first event, so a cursor or a span ID always lands on the same page.
import { UserInputError } from "../../errors";

/** Rough size of one page of transcript JSON, in characters. */
const PAGE_CHAR_BUDGET = 25_000;

const CURSOR_PREFIX = "events:";
const INVALID_CURSOR_MESSAGE =
  "Invalid cursor. Pass `page.nextCursor` or `page.previousCursor` from the previous get_agent_conversation_details call, with the same other inputs.";

export interface TranscriptItem {
  spanId: string;
  timestamp: number;
}

export interface TranscriptPage {
  number: number;
  totalPages: number;
  totalEvents: number;
  eventCount: number;
  remainingEvents: number;
  spanSummaryCount: number;
  remainingSpanSummaries: number;
  nextCursor: string | null;
  previousCursor: string | null;
}

type Unit<E, S> = { event?: E; summaries: S[]; size: number };

function jsonSize(value: unknown): number {
  return JSON.stringify(value).length;
}

/** Index of the first event at or after `timestamp`, or -1 when none is. */
function firstEventAtOrAfter(
  events: readonly TranscriptItem[],
  timestamp: number,
): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((events[middle]?.timestamp ?? Infinity) < timestamp) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low < events.length ? low : -1;
}

/**
 * Splits the transcript into units that stay together on a page: one per
 * timeline event, each carrying the span summaries anchored to it. A span is
 * anchored to its first event, or, when it has none (such as an agent span),
 * to the first event that starts at or after it. With no timeline events,
 * each span summary is its own unit.
 */
function buildUnits<E extends TranscriptItem, S extends TranscriptItem>(
  events: readonly E[],
  summaries: readonly S[],
): { units: Unit<E, S>[]; unitIndexBySpanId: Map<string, number> } {
  const unitIndexBySpanId = new Map<string, number>();
  if (events.length === 0) {
    const units = summaries.map((summary, index) => {
      unitIndexBySpanId.set(summary.spanId, index);
      return { summaries: [summary], size: jsonSize(summary) };
    });
    return { units, unitIndexBySpanId };
  }

  const units: Unit<E, S>[] = events.map((event) => ({
    event,
    summaries: [],
    size: jsonSize(event),
  }));
  const firstEventBySpanId = new Map<string, number>();
  for (const [index, event] of events.entries()) {
    if (!firstEventBySpanId.has(event.spanId)) {
      firstEventBySpanId.set(event.spanId, index);
    }
  }
  for (const summary of summaries) {
    let index = firstEventBySpanId.get(summary.spanId);
    if (index === undefined) {
      index = firstEventAtOrAfter(events, summary.timestamp);
      if (index === -1) {
        index = events.length - 1;
      }
    }
    const unit = units[index];
    if (unit) {
      unit.summaries.push(summary);
      unit.size += jsonSize(summary);
    }
    unitIndexBySpanId.set(summary.spanId, index);
  }
  return { units, unitIndexBySpanId };
}

/** First unit index of each page. A unit larger than the budget gets a page of its own. */
function pageStarts(units: readonly Unit<unknown, unknown>[]) {
  const starts = [0];
  let size = 0;
  for (const [index, unit] of units.entries()) {
    if (index > 0 && size + unit.size > PAGE_CHAR_BUDGET) {
      starts.push(index);
      size = 0;
    }
    size += unit.size;
  }
  return starts;
}

function encodeCursor(unitIndex: number): string {
  return `${CURSOR_PREFIX}${unitIndex}`;
}

function decodeCursor(cursor: string, unitCount: number): number {
  const match = /^events:(\d+)$/.exec(cursor.trim());
  const index = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  if (!Number.isSafeInteger(index) || index >= Math.max(unitCount, 1)) {
    throw new UserInputError(INVALID_CURSOR_MESSAGE);
  }
  return index;
}

function compareItems(a: TranscriptItem, b: TranscriptItem): number {
  return a.timestamp - b.timestamp || a.spanId.localeCompare(b.spanId);
}

/**
 * Returns one page of a chronological transcript and its span summaries.
 * `cursor` comes from a previous page; `spanId` returns the page that holds
 * that span. Both select the page that contains the position they point at.
 */
export function paginateTranscript<
  E extends TranscriptItem,
  S extends TranscriptItem,
>({
  events,
  summaries,
  cursor,
  spanId,
  conversationLabel,
}: {
  events: readonly E[];
  summaries: readonly S[];
  cursor?: string | undefined;
  spanId?: string | undefined;
  /** Names the transcript in the error for an unknown `spanId`. */
  conversationLabel: string;
}): { events: E[]; summaries: S[]; page: TranscriptPage } {
  if (cursor && spanId) {
    throw new UserInputError("Pass either `cursor` or `spanId`, not both.");
  }

  const { units, unitIndexBySpanId } = buildUnits(events, summaries);
  const starts = pageStarts(units);

  let position = 0;
  if (cursor) {
    position = decodeCursor(cursor, units.length);
  } else if (spanId) {
    const index = unitIndexBySpanId.get(spanId.toLowerCase());
    if (index === undefined) {
      throw new UserInputError(
        `Span ${spanId} is not part of ${conversationLabel}. Use a span ID from its \`timeline\` or \`spanSummaries\`.`,
      );
    }
    position = index;
  }

  const pageIndex = starts.findLastIndex((start) => start <= position);
  const start = starts[pageIndex] ?? 0;
  const end = starts[pageIndex + 1] ?? units.length;
  const pageUnits = units.slice(start, end);
  const pageEvents = pageUnits.flatMap((unit) =>
    unit.event ? [unit.event] : [],
  );
  const pageSummaries = pageUnits
    .flatMap((unit) => unit.summaries)
    .sort(compareItems);
  const eventsBefore = units
    .slice(0, start)
    .filter((unit) => unit.event).length;
  const summariesBefore = units
    .slice(0, start)
    .reduce((count, unit) => count + unit.summaries.length, 0);

  return {
    events: pageEvents,
    summaries: pageSummaries,
    page: {
      number: pageIndex + 1,
      totalPages: starts.length,
      totalEvents: events.length,
      eventCount: pageEvents.length,
      remainingEvents: events.length - eventsBefore - pageEvents.length,
      spanSummaryCount: pageSummaries.length,
      remainingSpanSummaries:
        summaries.length - summariesBefore - pageSummaries.length,
      nextCursor: end < units.length ? encodeCursor(end) : null,
      previousCursor:
        pageIndex > 0 ? encodeCursor(starts[pageIndex - 1] ?? 0) : null,
    },
  };
}
