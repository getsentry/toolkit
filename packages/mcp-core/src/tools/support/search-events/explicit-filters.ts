import {
  type FilterToken,
  type ParseResultToken,
  parseSearch,
} from "@sentry/search-syntax/parser";
import { BooleanOperator, Token } from "@sentry/search-syntax/tokens";
import {
  isStructuredFilter,
  looksLikeSentrySearchSyntax,
  type SearchSyntaxDataset,
} from "./utils";

type ExplicitFilter = {
  text: string;
  key: string;
  /** Negation, operator, and unquoted value: the filter without its key. */
  condition: string;
  inGroup: boolean;
};

/** How a translation changed the caller's explicit search terms. */
export type ChangedExplicitFilters = {
  /** Filters from the caller's query that the translation dropped or changed. */
  filters: string[];
  /** True when the translation removed an OR or added a top-level OR. */
  or: boolean;
};

function parseQuery(
  query: string,
  dataset: SearchSyntaxDataset,
): ParseResultToken[] | null {
  return parseSearch(query, { config: { allowRegex: dataset === "logs" } });
}

// The grammar rejects line breaks outside quotes; they only separate terms.
// Replace each one with a space so token offsets still index the query.
const normalizeLineBreaks = (query: string) =>
  query.trim().replace(/[\r\n]/g, " ");

// Prose like `is:unresolved, level:error` ends unquoted values with punctuation.
const TRAILING_PROSE_PUNCTUATION = /[,;.]+$/;

function isUnquotedText(filter: FilterToken): boolean {
  return filter.value.type === Token.VALUE_TEXT && !filter.value.quoted;
}

function filterCondition(filter: FilterToken): string {
  const value =
    filter.value.type === Token.VALUE_TEXT
      ? filter.value.value
      : filter.value.text;
  const condition = `${filter.negated ? "!" : ""}${filter.operator}${value}`;
  return isUnquotedText(filter)
    ? condition.replace(TRAILING_PROSE_PUNCTUATION, "")
    : condition;
}

function collectFilters(
  query: string,
  tokens: readonly ParseResultToken[],
  dataset: SearchSyntaxDataset,
  inGroup = false,
  filters: ExplicitFilter[] = [],
): ExplicitFilter[] {
  for (const token of tokens) {
    if (token.type === Token.LOGIC_GROUP) {
      collectFilters(query, token.inner, dataset, true, filters);
    } else if (
      token.type === Token.FILTER &&
      isStructuredFilter(query, token, dataset)
    ) {
      filters.push({
        text: isUnquotedText(token)
          ? token.text.replace(TRAILING_PROSE_PUNCTUATION, "")
          : token.text,
        key: token.key.text.toLowerCase(),
        condition: filterCondition(token),
        inGroup,
      });
    }
  }
  return filters;
}

const isOr = (token: ParseResultToken) =>
  token.type === Token.LOGIC_BOOLEAN && token.value === BooleanOperator.OR;

function countOrOperators(tokens: readonly ParseResultToken[]): number {
  let count = 0;
  for (const token of tokens) {
    if (token.type === Token.LOGIC_GROUP) {
      count += countOrOperators(token.inner);
    } else if (isOr(token)) {
      count += 1;
    }
  }
  return count;
}

const sameFilter = (left: ExplicitFilter, right: ExplicitFilter) =>
  left.key === right.key &&
  left.condition === right.condition &&
  left.inGroup === right.inGroup;

// A rename keeps the caller's filter only when the keys share a word, as in
// `http.status` to `http.response.status_code`, so `environment:production`
// cannot become `release:production`.
const keyWords = (key: string) =>
  key.split(/[^a-z0-9]+/).filter((word) => word.length >= 3);

const isRelatedKey = (left: string, right: string) => {
  const words = new Set(keyWords(left));
  return keyWords(right).some((word) => words.has(word));
};

const isRename = (original: ExplicitFilter, translated: ExplicitFilter) =>
  original.condition === translated.condition &&
  original.inGroup === translated.inGroup &&
  isRelatedKey(original.key, translated.key);

/**
 * Check that a translated query kept the caller's explicit search terms.
 *
 * The translation agent turns the natural-language words of a mixed query
 * into filters. It must not drop a `key:value` filter the caller wrote,
 * change its value, move it into or out of parentheses, or change the OR
 * logic. This only checks; it never edits the translation, because splicing
 * filters into an agent's query can build a search nobody wrote. When the
 * check fails, the caller's query runs as written.
 *
 * `allowKeyRenames` accepts the same condition under a related key, for event
 * datasets where the agent maps guessed names to real attributes.
 *
 * Returns null when the translation kept every explicit term.
 */
export function findChangedExplicitFilters(params: {
  originalQuery: string;
  translatedQuery: string;
  dataset: SearchSyntaxDataset;
  allowKeyRenames: boolean;
}): ChangedExplicitFilters | null {
  const originalQuery = normalizeLineBreaks(params.originalQuery);
  const translatedQuery = normalizeLineBreaks(params.translatedQuery);
  if (!looksLikeSentrySearchSyntax(originalQuery, params.dataset)) {
    return null;
  }

  const originalTokens = parseQuery(originalQuery, params.dataset);
  const translatedTokens = parseQuery(translatedQuery, params.dataset);
  if (!originalTokens || !translatedTokens) {
    return null;
  }

  // Match filters one to one so repeated keys keep their count.
  const unmatched = collectFilters(
    translatedQuery,
    translatedTokens,
    params.dataset,
  );
  const takeMatch = (matches: (filter: ExplicitFilter) => boolean) => {
    const index = unmatched.findIndex(matches);
    return index === -1 ? false : unmatched.splice(index, 1).length > 0;
  };
  const filters = collectFilters(originalQuery, originalTokens, params.dataset)
    .filter((filter) => !takeMatch((other) => sameFilter(filter, other)))
    .filter(
      (filter) =>
        !(
          params.allowKeyRenames &&
          takeMatch((other) => isRename(filter, other))
        ),
    )
    .map((filter) => filter.text);

  // Sentry binds implicit AND tighter than OR, so a new top-level OR makes
  // every other filter optional.
  const or =
    countOrOperators(translatedTokens) < countOrOperators(originalTokens) ||
    translatedTokens.filter(isOr).length > originalTokens.filter(isOr).length;

  return filters.length > 0 || or ? { filters, or } : null;
}

/** Note for a mixed query that ran as written because its translation changed it. */
export function formatRanAsWrittenNote(params: {
  query: string;
  translatedQuery: string;
  changed: ChangedExplicitFilters;
}): string {
  const changes = [
    ...(params.changed.filters.length > 0
      ? [
          `dropped or changed ${params.changed.filters.map((filter) => `\`${filter}\``).join(", ")}`,
        ]
      : []),
    ...(params.changed.or ? ["changed the OR logic"] : []),
  ].join(" and ");
  const translated = params.translatedQuery.trim()
    ? `\`${params.translatedQuery.trim()}\``
    : "an empty query";
  return `**Note:** Ran \`${params.query.trim()}\` as written. Translating its natural-language words gave ${translated}, which ${changes}, so it did not run. Unquoted words are matched as text; to search by them, write them as \`key:value\` filters next to the filters you wrote.`;
}
