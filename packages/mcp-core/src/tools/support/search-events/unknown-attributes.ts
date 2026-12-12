import { getActiveSpan } from "@sentry/core";
import { inlineCode } from "@sentry/toolkit-core/markdown";
import {
  ApiClientError,
  type EventsValidationResult,
  type SentryApiService,
} from "../../../api-client";
import { ConfigurationError } from "../../../errors";
import {
  formatAvailableToolCallInstruction,
  type ToolSession,
} from "../../../internal/tool-helpers/tool-call-formatting";
import { logIssue } from "../../../telem/logging";
import { fetchCustomAttributes } from "./utils";

const UNKNOWN_ATTRIBUTE_ERROR = "Unknown attribute";
/** Unknown names to look up. Each one costs an attributes request. */
const MAX_UNKNOWN_NAMES = 3;
const MAX_SUGGESTIONS = 3;
/** Shorter name parts, such as `id`, match too many keys to narrow a search. */
const MIN_SEARCH_TOKEN_LENGTH = 3;

/**
 * Names that other log tools use for a Sentry log field. Sentry defines these
 * fields on every log, so they need no lookup.
 */
const LOG_FIELD_SYNONYMS: Readonly<Record<string, string>> = {
  level: "severity",
  "log.level": "severity",
};

/**
 * Attribute names the validate endpoint reported as unknown, in the order
 * Sentry returned them.
 */
export function collectUnknownAttributeNames(
  validation: EventsValidationResult,
): string[] {
  const isUnknown = (item: { valid: boolean; error?: string }) =>
    !item.valid && item.error === UNKNOWN_ATTRIBUTE_ERROR;
  const names = [
    ...[...validation.query.fields, ...validation.field]
      .filter(isUnknown)
      .map((item) => item.name),
    // A leading `-` on a sort is its direction, not part of the name.
    ...validation.orderby
      .filter(isUnknown)
      .map((item) => item.name.replace(/^-/, "")),
  ];
  return [...new Set(names)];
}

/** `tags[foo,number]` -> `foo`, and `-foo` (meant as negation) -> `foo`. */
function bareName(name: string): string {
  const typed = /^tags\[(.+),(?:string|number|boolean|array)\]$/.exec(name);
  return (typed?.[1] ?? name).replace(/^-+/, "");
}

/** Lowercase name parts split at separators and camelCase boundaries. */
function nameTokens(name: string): string[] {
  return bareName(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function compactName(name: string): string {
  return nameTokens(name).join("");
}

/** Lower is closer; null means unrelated. */
function rankCandidate(unknown: string, candidate: string): number[] | null {
  const unknownCompact = compactName(unknown);
  const candidateCompact = compactName(candidate);
  if (!unknownCompact || !candidateCompact) {
    return null;
  }
  // `request_id` vs `request.id` or `requestId`, or the same name with
  // another type, such as `tags[foo,number]` for `foo`.
  if (unknownCompact === candidateCompact) {
    return [0, candidate.length];
  }
  const shorter =
    unknownCompact.length < candidateCompact.length
      ? unknownCompact
      : candidateCompact;
  if (
    shorter.length >= MIN_SEARCH_TOKEN_LENGTH &&
    (candidateCompact.includes(unknownCompact) ||
      unknownCompact.includes(candidateCompact))
  ) {
    return [1, candidate.length];
  }
  // Short parts such as `id` are in too many keys to mean anything.
  const unknownTokens = new Set(
    nameTokens(unknown).filter(
      (token) => token.length >= MIN_SEARCH_TOKEN_LENGTH,
    ),
  );
  const candidateTokens = nameTokens(candidate);
  const shared = candidateTokens.filter((token) =>
    unknownTokens.has(token),
  ).length;
  if (shared === 0) {
    return null;
  }
  return [2, -shared, candidateTokens.length - shared, candidate.length];
}

function compareRanks(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * The closest existing attribute keys to an unknown name, best first.
 */
export function rankAttributeSuggestions(
  unknown: string,
  keys: readonly string[],
): string[] {
  const synonym = logFieldSynonym(unknown);
  const ranked = [...new Set(keys)]
    .filter((key) => key !== unknown && key !== synonym)
    .flatMap((key) => {
      const rank = rankCandidate(unknown, key);
      return rank ? [{ key, rank }] : [];
    })
    .sort((a, b) => compareRanks(a.rank, b.rank) || a.key.localeCompare(b.key))
    .map(({ key }) => key);
  return (synonym ? [synonym, ...ranked] : ranked).slice(0, MAX_SUGGESTIONS);
}

function logFieldSynonym(name: string): string | undefined {
  return LOG_FIELD_SYNONYMS[bareName(name).toLowerCase()];
}

/** The longest name part, so the substring search stays narrow. */
function searchToken(name: string): string | undefined {
  if (logFieldSynonym(name)) {
    return undefined;
  }
  // Split camelCase too, so `orderId` also finds `order_id`.
  const tokens = nameTokens(name).filter(
    (token) => token.length >= MIN_SEARCH_TOKEN_LENGTH,
  );
  return tokens.sort((a, b) => b.length - a.length)[0];
}

/**
 * Recovery hints for unknown log attributes: the closest keys that exist in
 * the same project and time window, and a pointer to `search_attributes`.
 *
 * The lookup is best effort. When it fails, the hints still name the tool
 * that lists the keys, and the validation error stays the same.
 */
export async function getUnknownAttributeHints({
  apiService,
  organizationSlug,
  projectId,
  timeParams,
  validation,
  session,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  projectId?: string | undefined;
  timeParams: { statsPeriod?: string; start?: string; end?: string };
  validation: EventsValidationResult;
  session: ToolSession;
}): Promise<string[]> {
  const unknownNames = collectUnknownAttributeNames(validation).slice(
    0,
    MAX_UNKNOWN_NAMES,
  );
  if (unknownNames.length === 0) {
    return [];
  }

  const lookups = await Promise.all(
    unknownNames.map(async (name) => {
      const token = searchToken(name);
      if (!token) {
        return [];
      }
      try {
        const { attributes } = await fetchCustomAttributes(
          apiService,
          organizationSlug,
          "logs",
          projectId,
          timeParams,
          { substringMatch: token },
        );
        return Object.keys(attributes);
      } catch (error) {
        if (
          !apiService.signal?.aborted &&
          !(error instanceof ApiClientError) &&
          !(error instanceof ConfigurationError)
        ) {
          logIssue(error, {
            loggerScope: ["tools", "search-events", "unknown-attribute-hints"],
            contexts: {
              request: { organizationSlug, substringMatch: token },
            },
          });
        }
        return [];
      }
    }),
  );

  const hints: string[] = [];
  let suggestionCount = 0;
  for (const [index, name] of unknownNames.entries()) {
    const suggestions = rankAttributeSuggestions(name, lookups[index] ?? []);
    suggestionCount += suggestions.length;
    if (suggestions.length > 0) {
      hints.push(
        `No logs in the searched projects and time range have ${inlineCode(name)}. Closest attributes that do: ${suggestions.map(inlineCode).join(", ")}.`,
      );
    }
  }

  if (unknownNames.some((name) => /^-\w/.test(name))) {
    hints.push(
      "Sentry search negates a filter with `!`, not `-`: write `!message:foo`.",
    );
  }

  const searchAttributes = formatAvailableToolCallInstruction({
    toolName: "search_attributes",
    purpose:
      "with `dataset: logs` and the same project and period to find the exact key, including custom attributes.",
    ...session,
  });
  if (searchAttributes) {
    hints.push(`${searchAttributes} Then retry with that key.`);
  }

  getActiveSpan()?.setAttribute(
    "app.search_events.validation.unknown_attribute_suggestions",
    suggestionCount,
  );
  return hints;
}
