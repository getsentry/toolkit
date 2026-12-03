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
  start: number;
  end: number;
  inGroup: boolean;
};

type PreservedFilters = {
  /** The query to run. */
  query: string;
  /** Filters from the caller's query that were put back. */
  restoredFilters: string[];
  /** True when the caller's query ran as written. */
  ranAsWritten: boolean;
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
        start: token.location.start.offset,
        end: token.location.end.offset,
        inGroup,
      });
    }
  }
  return filters;
}

function countOrOperators(tokens: readonly ParseResultToken[]): number {
  let count = 0;
  for (const token of tokens) {
    if (token.type === Token.LOGIC_GROUP) {
      count += countOrOperators(token.inner);
    } else if (
      token.type === Token.LOGIC_BOOLEAN &&
      token.value === BooleanOperator.OR
    ) {
      count += 1;
    }
  }
  return count;
}

const sameFilter = (left: ExplicitFilter, right: ExplicitFilter) =>
  left.key === right.key && left.condition === right.condition;

// A rename keeps the caller's filter only when the keys share a word, as in
// `http.status` to `http.response.status_code`, so `environment:production`
// cannot become `release:production`.
const keyWords = (key: string) =>
  key.split(/[^a-z0-9]+/).filter((word) => word.length >= 3);

const isRelatedKey = (left: string, right: string) => {
  const words = new Set(keyWords(left));
  return keyWords(right).some((word) => words.has(word));
};

/**
 * Keep the caller's explicit `key:value` filters through the query repair.
 *
 * The repair agent can drop a filter, change its value, rename its key, or turn
 * OR into AND, which silently runs a broader or different search. Filters the
 * caller wrote are authoritative: a changed or dropped filter is put back, and
 * Sentry rejects it if it is invalid. When the repair changed the OR logic or
 * dropped a filter inside parentheses, the caller's query runs as written.
 *
 * `allowKeyRenames` accepts the same condition under a related key, for event
 * datasets where the repair maps guessed names to real attributes.
 */
export function preserveExplicitFilters(params: {
  originalQuery: string;
  repairedQuery: string;
  dataset: SearchSyntaxDataset;
  allowKeyRenames: boolean;
}): PreservedFilters {
  const originalQuery = normalizeLineBreaks(params.originalQuery);
  const repairedQuery = normalizeLineBreaks(params.repairedQuery);
  const unchanged = {
    query: repairedQuery,
    restoredFilters: [],
    ranAsWritten: false,
  };
  if (!looksLikeSentrySearchSyntax(originalQuery, params.dataset)) {
    return unchanged;
  }

  const originalTokens = parseQuery(originalQuery, params.dataset);
  const repairedTokens = parseQuery(repairedQuery, params.dataset);
  if (!originalTokens || !repairedTokens) {
    return unchanged;
  }

  const originalFilters = collectFilters(
    originalQuery,
    originalTokens,
    params.dataset,
  );
  const repairedFilters = collectFilters(
    repairedQuery,
    repairedTokens,
    params.dataset,
  );

  // Match filters one to one so repeated keys keep their count.
  const unmatchedRepaired = [...repairedFilters];
  const takeMatch = (matches: (filter: ExplicitFilter) => boolean) => {
    const index = unmatchedRepaired.findIndex(matches);
    return index === -1 ? false : unmatchedRepaired.splice(index, 1).length > 0;
  };
  let missing = originalFilters.filter(
    (filter) => !takeMatch((repaired) => sameFilter(filter, repaired)),
  );
  if (params.allowKeyRenames) {
    missing = missing.filter(
      (filter) =>
        !takeMatch(
          (repaired) =>
            repaired.condition === filter.condition &&
            isRelatedKey(repaired.key, filter.key),
        ),
    );
  }

  const ranAsWritten = {
    query: originalQuery,
    restoredFilters: [],
    ranAsWritten: true,
  };
  if (countOrOperators(repairedTokens) < countOrOperators(originalTokens)) {
    return ranAsWritten;
  }
  if (missing.length === 0) {
    return unchanged;
  }
  // Sentry binds implicit AND tighter than OR, so an appended filter would
  // constrain only the last OR branch, and removing an operand can leave a
  // dangling OR. Run the caller's query instead of editing around an OR.
  if (
    missing.some((filter) => filter.inGroup) ||
    countOrOperators(repairedTokens) > 0
  ) {
    return ranAsWritten;
  }

  // Drop the repair's version of each changed filter: the same key with a new
  // value, or the same condition under an unrelated key.
  const replaced = unmatchedRepaired.filter(
    (repaired) =>
      !repaired.inGroup &&
      missing.some(
        (filter) =>
          filter.key === repaired.key ||
          filter.condition === repaired.condition,
      ),
  );
  let query = repairedQuery;
  for (const filter of replaced.sort((a, b) => b.start - a.start)) {
    query = `${query.slice(0, filter.start)}${query.slice(filter.end)}`;
  }
  query = [query, ...missing.map((filter) => filter.text)]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    query,
    restoredFilters: missing.map((filter) => filter.text),
    ranAsWritten: false,
  };
}

/** Note telling the caller its filters were kept, or null when nothing changed. */
export function formatPreservedFiltersNote(
  preserved: PreservedFilters,
): string | null {
  if (preserved.ranAsWritten) {
    return `**Note:** Ran the query as written, because the query repair changed a query that uses OR or grouping. Ran \`${preserved.query}\`.`;
  }
  if (preserved.restoredFilters.length === 0) {
    return null;
  }
  const filters = preserved.restoredFilters
    .map((filter) => `\`${filter}\``)
    .join(", ");
  return `**Note:** Kept ${filters} from the query; the query repair had dropped or changed ${preserved.restoredFilters.length === 1 ? "it" : "them"}. Ran \`${preserved.query}\`.`;
}
