/**
 * In-memory evaluation of Sentry search queries.
 *
 * `search-query.ts` repairs queries before they reach the Sentry API, which
 * evaluates them. Sentry Local has no API behind it: its daemon serves the
 * Sentry routes that CLI commands call and has to evaluate `--query` itself.
 * This module does that over any item that can return a field's value.
 *
 * It evaluates the parser's tokens, not the {@link SearchNode}s of
 * `search-query.ts`: those keep only what the rewriter needs and lose
 * `has:`, boolean, and relative date filters.
 *
 * Supported: implicit AND, `OR`, parentheses, `key:value` with `*`
 * wildcards, `!key:value`, `key:[a,b]`, `has:key` and `!has:key`, numeric,
 * duration, and date comparisons (`>`, `>=`, `<`, `<=`, `!=`), relative dates
 * (`-1h` is the last hour, `+1h` older than an hour), booleans, and free
 * text, which matches the free-text field as a substring. Values match case
 * sensitively, like Sentry's default.
 *
 * Not supported, and refused by {@link parseMatchQuery}: aggregates (`count():>1`),
 * `is:`, sizes, percentages, regex, and array filters.
 *
 * A missing field never matches a positive filter and always matches a
 * negated one.
 */

import {
  type FilterToken,
  type FreeTextToken,
  type KeyToken,
  type ParseResultToken,
  parseSearch,
  type ValueToken,
} from "@sentry/search-syntax/parser";
import {
  BooleanOperator,
  FilterType,
  TermOperator,
  Token,
} from "@sentry/search-syntax/tokens";
import { SearchQueryError } from "./search-query.js";

/** A field's value as {@link matchSearch} reads it. Dates and durations are milliseconds. */
export type SearchFieldValue = string | number | boolean | null | undefined;

/** What a field lookup returns: a field with several values matches when any does. */
export type SearchField = SearchFieldValue | readonly string[];

/** Keys whose filters parse as typed values instead of text. */
export type SearchFieldTypes = {
  readonly boolean?: Iterable<string>;
  /** Values in milliseconds. */
  readonly duration?: Iterable<string>;
  readonly numeric?: Iterable<string>;
  /** Values in milliseconds since the epoch. */
  readonly date?: Iterable<string>;
};

/** A query parsed by {@link parseMatchQuery}. */
export type MatchQuery = readonly ParseResultToken[];

/** Options for {@link matchSearch}. */
export type MatchSearchOptions = {
  /** Field that free text searches. Default `message`. */
  readonly freeTextKey?: string;
  /** Current time in milliseconds, for relative dates. Default `Date.now()`. */
  readonly now?: number;
};

const SUPPORTED_FILTERS: ReadonlySet<FilterType> = new Set([
  FilterType.TEXT,
  FilterType.TEXT_IN,
  FilterType.NUMERIC,
  FilterType.NUMERIC_IN,
  FilterType.DURATION,
  FilterType.DATE,
  FilterType.SPECIFIC_DATE,
  FilterType.RELATIVE_DATE,
  FilterType.BOOLEAN,
  FilterType.HAS,
]);

const NUMBER_UNITS: Readonly<Record<string, number>> = {
  k: 1e3,
  m: 1e6,
  b: 1e9,
};

const DURATION_UNIT_MS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  sec: 1000,
  second: 1000,
  seconds: 1000,
  m: 60_000,
  min: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
  w: 604_800_000,
  wk: 604_800_000,
  week: 604_800_000,
  weeks: 604_800_000,
};

const DAY_MS = 86_400_000;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parse a query for {@link matchSearch}.
 *
 * @throws {SearchQueryError} When the query doesn't parse or uses a filter
 *   this module can't evaluate
 */
export function parseMatchQuery(
  query: string,
  types: SearchFieldTypes = {},
): MatchQuery {
  const tokens = parseSearch(query, {
    config: {
      booleanKeys: new Set(types.boolean),
      durationKeys: new Set(types.duration),
      numericKeys: new Set(types.numeric),
      dateKeys: new Set(types.date),
    },
  });
  if (!tokens) {
    throw new SearchQueryError(`Could not parse search query: ${query}`);
  }
  assertSupported(tokens);
  return tokens;
}

function assertSupported(tokens: readonly ParseResultToken[]): void {
  for (const token of tokens) {
    if (token.type === Token.LOGIC_GROUP) {
      assertSupported(token.inner);
    } else if (token.type === Token.L_PAREN || token.type === Token.R_PAREN) {
      throw new SearchQueryError("Unbalanced parentheses in search query.");
    } else if (
      token.type === Token.FILTER &&
      (!SUPPORTED_FILTERS.has(token.filter) ||
        token.operator === TermOperator.MATCHES ||
        token.operator === TermOperator.DOES_NOT_MATCH ||
        token.key.type === Token.KEY_AGGREGATE ||
        token.key.type === Token.KEY_ARRAY_INCLUDES)
    ) {
      throw new SearchQueryError(`Unsupported search filter: ${token.text}`);
    }
  }
}

/**
 * Whether an item matches a query from {@link parseMatchQuery}.
 *
 * @param getField - The item's value or values for a search key, or `undefined`
 */
export function matchSearch(
  query: MatchQuery,
  getField: (key: string) => SearchField,
  options: MatchSearchOptions = {},
): boolean {
  const context: Context = {
    getField,
    freeTextKey: options.freeTextKey ?? "message",
    now: options.now ?? Date.now(),
  };
  return matchTokens(query, context);
}

type Context = {
  getField: (key: string) => SearchField;
  freeTextKey: string;
  now: number;
};

/** AND binds tighter than OR, as in Sentry's search. */
function matchTokens(
  tokens: readonly ParseResultToken[],
  context: Context,
): boolean {
  let any = false;
  let all = true;
  for (const token of tokens) {
    if (token.type === Token.LOGIC_BOOLEAN) {
      if (token.value === BooleanOperator.OR) {
        any ||= all;
        all = true;
      }
      continue;
    }
    if (all) {
      all = matchToken(token, context);
    }
  }
  return any || all;
}

function matchToken(token: ParseResultToken, context: Context): boolean {
  switch (token.type) {
    case Token.FILTER:
      return token.negated !== matchFilter(token, context);
    case Token.FREE_TEXT:
      return matchFreeText(token, context);
    case Token.LOGIC_GROUP:
      return matchTokens(token.inner, context);
    default:
      return true;
  }
}

function keyName(key: KeyToken): string {
  switch (key.type) {
    case Token.KEY_SIMPLE:
      return key.value;
    case Token.KEY_EXPLICIT_TAG:
    case Token.KEY_EXPLICIT_STRING_TAG:
    case Token.KEY_EXPLICIT_NUMBER_TAG:
    case Token.KEY_EXPLICIT_BOOLEAN_TAG:
    case Token.KEY_EXPLICIT_FLAG:
    case Token.KEY_EXPLICIT_STRING_FLAG:
    case Token.KEY_EXPLICIT_NUMBER_FLAG:
      return key.key.value;
    default:
      return key.text;
  }
}

function isPresent(
  value: SearchFieldValue,
): value is string | number | boolean {
  return value !== undefined && value !== null && value !== "";
}

function fieldValues(
  context: Context,
  key: string,
): readonly SearchFieldValue[] {
  return [context.getField(key)].flat();
}

/** Match a filter, ignoring its negation. */
function matchFilter(token: FilterToken, context: Context): boolean {
  if (token.filter === FilterType.HAS) {
    const target = token.value;
    const name =
      target.type === Token.VALUE_TEXT
        ? target.value
        : keyName(target as KeyToken);
    return fieldValues(context, name).some(isPresent);
  }
  return fieldValues(context, keyName(token.key)).some((value) =>
    matchValue(token, value, context),
  );
}

/** Match one value of a filter's field, ignoring the filter's negation. */
function matchValue(
  token: FilterToken,
  value: SearchFieldValue,
  context: Context,
): boolean {
  if (!isPresent(value)) {
    return false;
  }
  const filterValue = token.value as ValueToken;
  switch (filterValue.type) {
    case Token.VALUE_TEXT:
      return compare(
        token.operator,
        textEquals(String(value), filterValue.value),
        String(value).localeCompare(filterValue.value),
      );
    case Token.VALUE_TEXT_LIST:
      return filterValue.items.some(
        (item) => item.value && textEquals(String(value), item.value.value),
      );
    case Token.VALUE_BOOLEAN:
      return String(value) === normalizeBoolean(filterValue.value);
    case Token.VALUE_NUMBER:
      return compareNumbers(token.operator, value, parseNumber(filterValue));
    case Token.VALUE_NUMBER_LIST:
      return filterValue.items.some(
        (item) => item.value && Number(value) === parseNumber(item.value),
      );
    case Token.VALUE_DURATION:
      return compareNumbers(
        token.operator,
        value,
        Number(filterValue.value) *
          (DURATION_UNIT_MS[filterValue.unit.toLowerCase()] ?? Number.NaN),
      );
    case Token.VALUE_RELATIVE_DATE: {
      const unit = DURATION_UNIT_MS[filterValue.unit] ?? Number.NaN;
      const cutoff = context.now - Number(filterValue.value) * unit;
      // `-1h`: within the last hour; `+1h`: older than an hour.
      return filterValue.sign === "-"
        ? Number(value) >= cutoff
        : Number(value) <= cutoff;
    }
    case Token.VALUE_ISO_8601_DATE: {
      const time = Date.parse(filterValue.value);
      if (
        token.operator === TermOperator.DEFAULT &&
        DATE_ONLY_RE.test(filterValue.value)
      ) {
        return Number(value) >= time && Number(value) < time + DAY_MS;
      }
      return compareNumbers(token.operator, value, time);
    }
    default:
      return false;
  }
}

/** Sentry's boolean values: `true`/`false`, also written `1`/`0`. */
function normalizeBoolean(value: string): string {
  const lower = value.toLowerCase();
  if (lower === "1") return "true";
  if (lower === "0") return "false";
  return lower;
}

function parseNumber(token: { value: string; unit: string | null }): number {
  const multiplier = token.unit
    ? (NUMBER_UNITS[token.unit.toLowerCase()] ?? Number.NaN)
    : 1;
  return Number(token.value) * multiplier;
}

function compareNumbers(
  operator: TermOperator,
  value: string | number | boolean,
  expected: number,
): boolean {
  const actual = Number(value);
  if (Number.isNaN(actual) || Number.isNaN(expected)) {
    return false;
  }
  return compare(operator, actual === expected, actual - expected);
}

/** Apply a comparison operator to an equality result and an ordering. */
function compare(
  operator: TermOperator,
  equal: boolean,
  order: number,
): boolean {
  switch (operator) {
    case TermOperator.GREATER_THAN:
      return order > 0;
    case TermOperator.GREATER_THAN_EQUAL:
      return order >= 0;
    case TermOperator.LESS_THAN:
      return order < 0;
    case TermOperator.LESS_THAN_EQUAL:
      return order <= 0;
    case TermOperator.NOT_EQUAL:
      return !equal;
    default:
      return equal;
  }
}

/** Exact match, or a wildcard match when the expected value has `*`. */
function textEquals(actual: string, expected: string): boolean {
  if (!expected.includes("*")) {
    return actual === expected;
  }
  return wildcardRegExp(expected).test(actual);
}

function wildcardRegExp(pattern: string): RegExp {
  // `\*` is a literal asterisk; any other `*` matches any run of characters.
  const source = pattern
    .split(/(\\\*|\*)/)
    .map((part) => {
      if (part === "*") return ".*";
      if (part === "\\*") return "\\*";
      return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`, "s");
}

/** Every term of the free text must be a substring of the free-text field. */
function matchFreeText(token: FreeTextToken, context: Context): boolean {
  const text = fieldValues(context, context.freeTextKey)
    .filter(isPresent)
    .join(" ");
  return freeTextTerms(token.value).every((term) => text.includes(term));
}

/**
 * Terms of free text: `"quoted text"` with `\` escapes, or runs of
 * non-space characters. One linear scan, so no input backtracks.
 */
function freeTextTerms(input: string): string[] {
  const terms: string[] = [];
  // Once a quote has no closing quote, no later one has either: its scan
  // read every later quote as escaped and reached the end.
  let quotesClose = true;
  let i = 0;
  while (i < input.length) {
    if (/\s/.test(input.charAt(i))) {
      i += 1;
      continue;
    }
    if (quotesClose && input.charAt(i) === '"') {
      let term = "";
      let j = i + 1;
      while (j < input.length && input.charAt(j) !== '"') {
        if (input.charAt(j) === "\\" && j + 1 < input.length) j += 1;
        term += input.charAt(j);
        j += 1;
      }
      if (j < input.length) {
        if (term) terms.push(term);
        i = j + 1;
        continue;
      }
      quotesClose = false;
    }
    // An unclosed quote is part of a plain term, as Sentry reads it.
    let end = i;
    while (end < input.length && !/\s/.test(input.charAt(end))) end += 1;
    terms.push(input.slice(i, end));
    i = end;
  }
  return terms;
}

/** Whether a query filters on `key` anywhere, also in groups or negated. */
export function hasFilterOn(query: MatchQuery, key: string): boolean {
  return query.some((token) =>
    token.type === Token.LOGIC_GROUP
      ? hasFilterOn(token.inner, key)
      : token.type === Token.FILTER && keyName(token.key) === key,
  );
}

/**
 * The first filter on text field `key` written as a comparison (`>`, `>=`,
 * `<`, `<=`, or `!=`), also in a group or negated. Like Sentry, the parser
 * reads the operator as part of the text, so such a filter finds nothing, and
 * a host can refuse it for a field that looks ordered, such as a severity.
 */
export function findComparison(
  query: MatchQuery,
  key: string,
): string | undefined {
  for (const token of query) {
    if (token.type === Token.LOGIC_GROUP) {
      const inner = findComparison(token.inner, key);
      if (inner) return inner;
    } else if (token.type === Token.FILTER && keyName(token.key) === key) {
      const value = token.value as ValueToken;
      if (
        value.type === Token.VALUE_TEXT &&
        !value.quoted &&
        /^(?:[<>]|!=)/.test(value.value)
      ) {
        return token.text;
      }
    }
  }
  return;
}

/**
 * The values of top-level, non-negated `key:value` and `key:[a,b]` filters on
 * `key`, and the query without them. Hosts use it for filters that select
 * what to search instead of matching items, such as `project:`.
 */
export function takeFilterValues(
  query: MatchQuery,
  key: string,
): { values: string[]; rest: MatchQuery } {
  const values: string[] = [];
  const rest: ParseResultToken[] = [];
  const hasOr = query.some(
    (token) =>
      token.type === Token.LOGIC_BOOLEAN && token.value === BooleanOperator.OR,
  );
  for (const token of query) {
    if (
      !hasOr &&
      token.type === Token.FILTER &&
      !token.negated &&
      token.operator === TermOperator.DEFAULT &&
      keyName(token.key) === key
    ) {
      const value = token.value as ValueToken;
      if (value.type === Token.VALUE_TEXT) {
        values.push(value.value);
        continue;
      }
      if (value.type === Token.VALUE_TEXT_LIST) {
        for (const item of value.items) {
          if (item.value) values.push(item.value.value);
        }
        continue;
      }
    }
    rest.push(token);
  }
  return { values, rest };
}
