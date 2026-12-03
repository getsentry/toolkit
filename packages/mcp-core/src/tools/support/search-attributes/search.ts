import { getActiveSpan } from "@sentry/core";
import {
  ApiClientError,
  ApiNotFoundError,
  type TraceItemAttribute,
  type TraceItemAttributeDetails,
} from "../../../api-client";
import { ConfigurationError, UserInputError } from "../../../errors";
import { hasAgentProvider } from "../../../internal/agents/provider-factory";
import { withProviderFallback } from "../../../internal/agents/provider-fallback";
import { apiServiceFromContext } from "../../../internal/tool-helpers/api";
import { logIssue, logWarn } from "../../../telem/logging";
import { setTargetTagsAndAttributes } from "../../../telem/scope";
import type { ServerContext } from "../../../types";
import { fetchCustomAttributes } from "../search-events/utils";
import {
  type AttributeMatches,
  generateKeyHintsAgent,
  shortlistAttributesAgent,
} from "./agent";
import type { SearchAttributesDataset } from "./config";
import {
  buildFindResult,
  buildListResult,
  getRecommendedKeysByDataset,
  type SearchAttributesOutput,
} from "./format";
import { fetchAttributeDetails, hasAttributeDetailsFeature } from "./utils";

export interface SearchAttributesParams {
  organizationSlug: string;
  projectSlug: string | null;
  query?: string | undefined;
  period?: string | undefined;
  regionUrl: string | null;
  limit?: number | undefined;
  dataset: SearchAttributesDataset;
}

const DEFAULT_PERIOD = "14d";
const LIST_LIMIT = 50;
const FIND_LIMIT = 10;
/**
 * The endpoint returns up to 1000 keys per type, sorted by name, then hides
 * some internal and superseded keys. So a list that was cut off can come back
 * a little short of 1000.
 */
const CUT_OFF_THRESHOLD = 900;

/**
 * Handler for search_attributes.
 */
export async function runSearchAttributes(
  params: SearchAttributesParams,
  context: ServerContext,
): Promise<SearchAttributesOutput> {
  const apiService = apiServiceFromContext(context, {
    regionUrl: params.regionUrl ?? undefined,
  });
  const organizationSlug = params.organizationSlug;

  setTargetTagsAndAttributes(params);

  // The attributes API filters by numeric project ID, not slug.
  let projectId: string | undefined;
  if (params.projectSlug) {
    const project = await apiService.getProject({
      organizationSlug,
      projectSlugOrId: params.projectSlug,
    });
    projectId = String(project.id);
  }

  const query = params.query || undefined;
  const period = params.period ?? DEFAULT_PERIOD;
  const dataset = params.dataset;

  const fetchRows = async (substringMatch?: string) => {
    const { attributes } = await fetchCustomAttributes(
      apiService,
      organizationSlug,
      dataset,
      projectId,
      { statsPeriod: period },
      { context: true, substringMatch },
    );
    return Object.values(attributes) as TraceItemAttribute[];
  };

  let rows = await fetchRows();
  // Set once the hint searches replace rows with a smaller set related to the
  // query, so the list fallback can say what it's showing.
  let narrowedByHints = false;
  // Set once hint searches ran without failing or reaching the limit. They
  // look through every key, so a match past the cut would have turned up.
  let allSearchHintCallsSuccessful = false;

  const rowsReachesLimit = mayBeCutOff(rows);

  const listAttributes = (fallbackNote?: string) =>
    buildListResult({
      dataset,
      period,
      query: query ?? null,
      attributes: rows,
      limit: params.limit ?? LIST_LIMIT,
      fallbackNote,
      mayBeIncomplete: rowsReachesLimit,
    });

  if (!query) {
    return recordResult(listAttributes(), { keyCapReached: rowsReachesLimit });
  }

  if (!hasAgentProvider()) {
    return recordResult(
      listAttributes(
        "Matching by `query` needs an AI provider, so these are the dataset's attributes instead.",
      ),
      { keyCapReached: rowsReachesLimit, fallback: "no_ai_provider" },
    );
  }

  // The endpoint sorts keys by name and stops at about 1000 per type, so in a
  // large org the right key can be past the cut. A substring search looks
  // through every key, so search again with hints made from the query.
  if (rowsReachesLimit) {
    const keyHints = await withAgentFallback<string[]>({
      operation: "search_attributes.key_hints",
      fallback: () => [],
      run: () =>
        generateKeyHintsAgent({
          query,
          dataset,
          abortSignal: apiService.signal,
        }),
    });
    // A hint search only adds keys, so a failed one is skipped rather than
    // failing the call. 4xx, config errors and aborted calls aren't ours to report.
    const searchHint = (hint: string) =>
      fetchRows(hint).catch((error: unknown) => {
        if (
          !apiService.signal?.aborted &&
          !(error instanceof ApiClientError) &&
          !(error instanceof ConfigurationError)
        ) {
          logIssue(error, {
            loggerScope: ["tools", "search-attributes", "key-hint-search"],
            contexts: {
              request: { organizationSlug, dataset, substringMatch: hint },
            },
          });
        }
        // Null, not [], so a failed search isn't mistaken for no match.
        return null;
      });

    // If there are results from the hints, use that + recommended keys
    // otherwise it defaults to the original exhaustive list
    const hintRows = await Promise.all(keyHints.map(searchHint));
    const searchedRows = hintRows.filter((r) => r !== null);
    allSearchHintCallsSuccessful =
      hintRows.length > 0 &&
      searchedRows.length === hintRows.length &&
      // it's not fully successful if there were some that were potentially cut off
      !searchedRows.some((r) => mayBeCutOff(r));
    if (searchedRows.some((r) => r.length > 0)) {
      const recommendedKeys = getRecommendedKeysByDataset(dataset);
      const recommendedRows = rows.filter((attribute) =>
        recommendedKeys.has(attribute.key),
      );
      rows = mergeByKey([recommendedRows, ...searchedRows]);
      narrowedByHints = true;
    }
  }

  const matches =
    rows.length === 0
      ? { candidates: [], reason: null }
      : await withAgentFallback<AttributeMatches | null>({
          operation: "search_attributes.shortlist",
          fallback: () => null,
          run: () =>
            shortlistAttributesAgent({
              query,
              dataset,
              attributes: rows,
              limit: params.limit ?? FIND_LIMIT,
              abortSignal: apiService.signal,
            }),
        });

  if (!matches) {
    return recordResult(
      listAttributes(
        narrowedByHints
          ? "The AI provider couldn't match `query` right now, so these are the attributes with names related to it, plus Sentry's common search fields."
          : "The AI provider couldn't match `query` right now, so these are the dataset's attributes instead.",
      ),
      { keyCapReached: rowsReachesLimit, fallback: "ai_unavailable" },
    );
  }

  const matchedAttributeDetails: Map<string, TraceItemAttributeDetails> =
    new Map();

  const matchedAttributes = matches.best
    ? [matches.best, ...matches.candidates]
    : matches.candidates;
  const hasAttributeDetailsFlag = await hasAttributeDetailsFeature(
    apiService,
    organizationSlug,
  );
  const attributeDetailsEnabled =
    projectId !== undefined &&
    matchedAttributes.length > 0 &&
    hasAttributeDetailsFlag;
  const attributesToGetDetailsFor = attributeDetailsEnabled
    ? matchedAttributes
    : [];

  // Details only add to a match, so the requests run in parallel and a failed
  // one leaves just its match without them. Each returns whether it got a 404.
  const attributeDetailsNotFound = await Promise.all(
    attributesToGetDetailsFor.map(async (attribute) => {
      try {
        matchedAttributeDetails.set(
          attribute.key,
          await fetchAttributeDetails(
            apiService,
            organizationSlug,
            {
              attributeName: attribute.name,
              attributeType: attribute.type,
              attributeSource: attribute.attributeSource,
            },
            projectId,
            { statsPeriod: period },
          ),
        );
        return false;
      } catch (error) {
        // 4xx, config errors and aborted calls aren't ours to report.
        if (
          !apiService.signal?.aborted &&
          !(error instanceof ApiClientError) &&
          !(error instanceof ConfigurationError)
        ) {
          logIssue(error, {
            loggerScope: ["tools", "search-attributes", "attribute-details"],
            contexts: {
              request: {
                organizationSlug,
                dataset,
                attributeName: attribute.name,
              },
            },
          });
        }
        return error instanceof ApiNotFoundError;
      }
    }),
  );

  const apiNotes = attributeDetailsNotFound.some(Boolean)
    ? ["Some additional attribute details are unavailable."]
    : [];
  // The details need a project, so say how to get them.
  if (hasAttributeDetailsFlag && projectId === undefined) {
    apiNotes.push(
      "Pass `projectSlug` to also look up additional details for each match.",
    );
  }

  return recordResult(
    buildFindResult({
      dataset,
      period,
      query,
      matches,
      attributeDetails: matchedAttributeDetails,
      totalAttributes: rows.length,
      mayBeIncomplete: !allSearchHintCallsSuccessful && rowsReachesLimit,
      apiNotes,
    }),
    { keyCapReached: rowsReachesLimit },
  );
}

/**
 * Records how the call ended on the tool span
 */
function recordResult(
  output: SearchAttributesOutput,
  {
    keyCapReached,
    fallback,
  }: {
    keyCapReached: boolean;
    fallback?: "no_ai_provider" | "ai_unavailable";
  },
): SearchAttributesOutput {
  let outcome: string;
  if (fallback) outcome = fallback;
  else if (output.totalAttributes === 0) outcome = "none_seen";
  else if (output.resultType === "list") outcome = "list";
  else if (output.best) outcome = "best_match";
  else if (output.attributes.length > 0) outcome = "candidates";
  else outcome = "no_match";

  getActiveSpan()?.setAttributes({
    "gen_ai.tool.call.result.count":
      output.attributes.length + (output.best ? 1 : 0),
    "app.search_attributes.outcome": outcome,
    "app.search_attributes.key_cap_reached": keyCapReached,
  });
  return output;
}

/**
 * Both agents here are optional, so also fall back when the model's reply is
 * unusable. callEmbeddedAgent reports that as a UserInputError, which
 * withProviderFallback lets through for tools that need the agent's answer.
 */
function withAgentFallback<T>({
  operation,
  fallback,
  run,
}: {
  operation: string;
  fallback: () => T;
  run: () => Promise<T>;
}): Promise<T> {
  return withProviderFallback({
    operation,
    fallback,
    run: async () => {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof UserInputError)) throw error;
        logWarn(error, {
          loggerScope: ["agents", "provider-fallback"],
          contexts: { aiProviderFallback: { operation, unusableOutput: true } },
        });
        return fallback();
      }
    },
  });
}

/** Whether any attribute type came back at or near the endpoint's per-type cap. */
function mayBeCutOff(attributes: TraceItemAttribute[]): boolean {
  const counts = new Map<string, number>();
  for (const { type } of attributes) {
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts.values()].some((count) => count >= CUT_OFF_THRESHOLD);
}

/** Merge attribute lists by key, keeping the first copy of each. */
function mergeByKey(lists: TraceItemAttribute[][]): TraceItemAttribute[] {
  const attributesByKey = new Map<string, TraceItemAttribute>();
  for (const attribute of lists.flat()) {
    if (!attributesByKey.has(attribute.key))
      attributesByKey.set(attribute.key, attribute);
  }
  return [...attributesByKey.values()];
}
