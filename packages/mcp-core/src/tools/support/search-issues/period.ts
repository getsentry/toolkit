import { inlineCode } from "@sentry/toolkit-core/markdown";
import { statsPeriodToSeconds } from "@sentry/toolkit-core/stats-period";
import {
  type FilterToken,
  type ParseResultToken,
  parseSearch,
} from "@sentry/search-syntax/parser";
import { Token } from "@sentry/search-syntax/tokens";
import {
  DEFAULT_SEARCH_ISSUES_PERIOD,
  SEARCH_ISSUES_PERIOD_VALUES,
  type SearchIssuesPeriodValue,
} from "../../../constants";

const ISSUE_TIME_FILTER_KEYS = new Set([
  "lastseen",
  "firstseen",
  "age",
  "timestamp",
  "event.timestamp",
  "activesince",
]);

/**
 * Time keys where an older-than bound (`+Nd`, `<-Nd`, `<ISO`) excludes issues
 * whose matching events only occurred inside the last `Nd`.
 */
const ACTIVITY_BOUNDED_TIME_KEYS = new Set([
  "lastseen",
  "timestamp",
  "event.timestamp",
]);

const MAX_SEARCH_ISSUES_PERIOD =
  "90d" as const satisfies SearchIssuesPeriodValue;

const SEARCH_ISSUES_PERIOD_ENTRIES: ReadonlyArray<{
  period: SearchIssuesPeriodValue;
  seconds: number;
}> = SEARCH_ISSUES_PERIOD_VALUES.map((period) => {
  const seconds = statsPeriodToSeconds(period);
  if (seconds === undefined) {
    throw new Error(`Invalid SEARCH_ISSUES_PERIOD_VALUES entry: ${period}`);
  }
  return { period, seconds };
});

const MAX_PERIOD_SECONDS = periodToSeconds(MAX_SEARCH_ISSUES_PERIOD);

const RELATIVE_TIME_FILTER_RE = /^(>=|<=|>|<|=)?([+-])?(\d+[smhdw])$/i;
const ABSOLUTE_TIME_FILTER_RE =
  /^(>=|<=|>|<|=)?(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i;
const ONE_DAY_MS = 86_400_000;

function periodToSeconds(period: SearchIssuesPeriodValue): number {
  const found = SEARCH_ISSUES_PERIOD_ENTRIES.find(
    (entry) => entry.period === period,
  );
  if (!found) {
    throw new Error(`Unknown search_issues period: ${period}`);
  }
  return found.seconds;
}

/**
 * Smallest supported `search_issues` period covering `requiredSeconds`, capped
 * at {@link MAX_SEARCH_ISSUES_PERIOD}.
 */
export function ceilingSearchIssuesPeriod(
  requiredSeconds: number,
): SearchIssuesPeriodValue {
  for (const entry of SEARCH_ISSUES_PERIOD_ENTRIES) {
    if (entry.seconds >= requiredSeconds) {
      return entry.period;
    }
  }
  return MAX_SEARCH_ISSUES_PERIOD;
}

export interface IssueQueryWindow {
  /** Minimum `statsPeriod` lookback in seconds needed to cover the filter. */
  seconds: number;
  /** Exact filter token from `query`, e.g. `lastSeen:-90d`. */
  token: string;
}

function* collectFilterTokens(
  tokens: readonly ParseResultToken[],
): Generator<FilterToken> {
  for (const token of tokens) {
    if (token.type === Token.FILTER) {
      yield token;
    } else if (token.type === Token.LOGIC_GROUP) {
      yield* collectFilterTokens(token.inner);
    }
  }
}

function stripQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1).trim();
  }
  return value;
}

function parseRelativeFilterSeconds(
  keyLower: string,
  value: string,
): number | undefined {
  const match = RELATIVE_TIME_FILTER_RE.exec(value);
  if (!match) {
    return undefined;
  }
  const op = match[1] ?? "";
  const sign = match[2] ?? "";
  const duration = match[3]?.toLowerCase();
  // Non-age date fields require an explicit +/- relative sign in Sentry search.
  if (!duration || (!sign && keyLower !== "age")) {
    return undefined;
  }
  const seconds = statsPeriodToSeconds(duration);
  if (seconds === undefined || seconds <= 0) {
    return undefined;
  }
  const isOlderThanBound =
    keyLower === "age"
      ? sign === "+" || op === ">" || op === ">="
      : sign === "+" || op === "<" || op === "<=";
  if (isOlderThanBound && ACTIVITY_BOUNDED_TIME_KEYS.has(keyLower)) {
    return seconds + 1;
  }
  return seconds;
}

function isValidUtcCalendarDate(datePart: string): boolean {
  const [yearStr, monthStr, dayStr] = datePart.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  return (
    utcDate.getUTCFullYear() === year &&
    utcDate.getUTCMonth() === month - 1 &&
    utcDate.getUTCDate() === day
  );
}

function parseAbsoluteFilterSeconds(
  keyLower: string,
  value: string,
  nowMs: number,
): number | undefined {
  if (keyLower === "age") {
    return undefined;
  }
  const match = ABSOLUTE_TIME_FILTER_RE.exec(value);
  if (!match) {
    return undefined;
  }
  const op = match[1] ?? "";
  const datePart = match[2];
  const timePart = match[3];
  const tzPart = match[4];
  if (!datePart || !isValidUtcCalendarDate(datePart)) {
    return undefined;
  }
  // Sentry treats timezone-less timestamps as UTC.
  const isoString = timePart
    ? `${datePart}T${timePart}${tzPart || "Z"}`
    : `${datePart}T00:00:00Z`;
  let targetMs = Date.parse(isoString);
  if (!Number.isFinite(targetMs)) {
    return undefined;
  }
  // In Sentry search, `>YYYY-MM-DD` (date only) means after the end of that UTC day.
  if (!timePart && op === ">") {
    targetMs += ONE_DAY_MS;
  }
  const elapsedMs = nowMs - targetMs;
  if (elapsedMs <= 0) {
    return undefined;
  }
  const isOlderThanBound = op === "<" || op === "<=";
  if (isOlderThanBound && ACTIVITY_BOUNDED_TIME_KEYS.has(keyLower)) {
    return Math.trunc(elapsedMs / 1000) + 1;
  }
  return Math.ceil(elapsedMs / 1000);
}

/**
 * Extract the widest non-negated time window filter from a Sentry issue search
 * query (`lastSeen`, `firstSeen`, `age`, `timestamp`, `event.timestamp`,
 * `activeSince`), or `null` when the query contains none.
 */
export function extractIssueQueryWindow(
  query: string,
  nowMs = Date.now(),
): IssueQueryWindow | null {
  const normalizedQuery = query.trim().replaceAll(/[\r\n]+/g, " ");
  if (!normalizedQuery) {
    return null;
  }
  const tokens = parseSearch(normalizedQuery, { config: { allowRegex: true } });
  if (!tokens) {
    return null;
  }

  let widest: IssueQueryWindow | null = null;
  for (const filter of collectFilterTokens(tokens)) {
    if (filter.negated) {
      continue;
    }
    const keyLower = normalizedQuery
      .slice(filter.key.location.start.offset, filter.key.location.end.offset)
      .toLowerCase();
    if (!ISSUE_TIME_FILTER_KEYS.has(keyLower)) {
      continue;
    }
    const rawToken = normalizedQuery.slice(
      filter.location.start.offset,
      filter.location.end.offset,
    );
    const rawValue = stripQuotes(
      normalizedQuery
        .slice(filter.key.location.end.offset + 1, filter.location.end.offset)
        .trim(),
    );
    if (!rawValue || rawValue.startsWith("!=")) {
      continue;
    }

    const seconds =
      parseRelativeFilterSeconds(keyLower, rawValue) ??
      parseAbsoluteFilterSeconds(keyLower, rawValue, nowMs);
    if (seconds === undefined) {
      continue;
    }
    if (!widest || seconds > widest.seconds) {
      widest = { seconds, token: rawToken };
    }
  }

  return widest;
}

export interface ResolveIssueSearchPeriodOptions {
  /** Period explicitly passed by the caller, or `undefined` when omitted. */
  explicitPeriod?: SearchIssuesPeriodValue | undefined;
  /** Final Sentry issue search query (after translation and boolean rewriting). */
  query: string;
  /** Optional relative `statsPeriod` returned by Seer's Issues strategy. */
  seerStatsPeriod?: string | undefined;
  /** Reference timestamp in ms for absolute ISO-8601 date filters. */
  nowMs?: number | undefined;
}

export interface ResolvedIssueSearchPeriod {
  period: SearchIssuesPeriodValue;
  note?: string;
}

type RequestedWindow = {
  seconds: number;
  description: string;
};

function getRequestedWindow(
  queryWindow: IssueQueryWindow | null,
  seerStatsPeriod?: string,
): RequestedWindow | null {
  const seerTrimmed = seerStatsPeriod?.trim() ?? "";
  const seerSeconds = seerTrimmed
    ? statsPeriodToSeconds(seerTrimmed)
    : undefined;

  const seerWindow: RequestedWindow | null =
    seerSeconds !== undefined && seerSeconds > 0
      ? {
          seconds: seerSeconds,
          description: `the translated ${inlineCode(seerTrimmed)} window`,
        }
      : null;
  const parsedQueryWindow: RequestedWindow | null = queryWindow
    ? {
        seconds: queryWindow.seconds,
        description: `${inlineCode(queryWindow.token)} in \`query\``,
      }
    : null;

  if (parsedQueryWindow && seerWindow) {
    return parsedQueryWindow.seconds >= seerWindow.seconds
      ? parsedQueryWindow
      : seerWindow;
  }
  return parsedQueryWindow ?? seerWindow;
}

/**
 * Resolve the `statsPeriod` (`period`) to send for `search_issues`.
 *
 * - Explicit caller `period`: always preserved; adds a note when `query` or
 *   Seer asks for a wider window than `period` allows.
 * - Omitted `period`: defaults to `30d` (or Seer's `statsPeriod` when present),
 *   widens up to `90d` to cover a wider window in `query` without shrinking
 *   below `30d` for shorter query filters, and adds a note when the requested
 *   window exceeds `90d`.
 */
export function resolveIssueSearchPeriod(
  options: ResolveIssueSearchPeriodOptions,
): ResolvedIssueSearchPeriod {
  const { explicitPeriod, query, seerStatsPeriod, nowMs } = options;
  const seerTrimmed = seerStatsPeriod?.trim() ?? "";
  const seerSeconds = seerTrimmed
    ? statsPeriodToSeconds(seerTrimmed)
    : undefined;
  const queryWindow = extractIssueQueryWindow(query, nowMs);

  let period: SearchIssuesPeriodValue;
  if (explicitPeriod !== undefined) {
    period = explicitPeriod;
  } else {
    period =
      seerSeconds !== undefined && seerSeconds > 0
        ? ceilingSearchIssuesPeriod(seerSeconds)
        : DEFAULT_SEARCH_ISSUES_PERIOD;
    if (queryWindow && queryWindow.seconds > periodToSeconds(period)) {
      period = ceilingSearchIssuesPeriod(queryWindow.seconds);
    }
  }

  const periodSeconds = periodToSeconds(period);
  const requestedWindow = getRequestedWindow(queryWindow, seerStatsPeriod);
  if (!requestedWindow || requestedWindow.seconds <= periodSeconds) {
    return { period };
  }

  if (explicitPeriod !== undefined) {
    if (requestedWindow.seconds <= MAX_PERIOD_SECONDS) {
      const suggested = ceilingSearchIssuesPeriod(requestedWindow.seconds);
      return {
        period,
        note: `\`period\` limited the search to issues with activity in the last \`${period}\`, which is shorter than ${requestedWindow.description}. Pass \`period: "${suggested}"\` to cover that window.`,
      };
    }
    return {
      period,
      note: `\`period\` limited the search to issues with activity in the last \`${period}\` (\`search_issues\` supports up to \`${MAX_SEARCH_ISSUES_PERIOD}\`), which is shorter than ${requestedWindow.description}.`,
    };
  }

  return {
    period,
    note: `\`period\` capped the search at \`${MAX_SEARCH_ISSUES_PERIOD}\` (the maximum supported window), which is shorter than ${requestedWindow.description}.`,
  };
}
