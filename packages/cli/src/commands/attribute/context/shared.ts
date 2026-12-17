/**
 * Flags, attribute and dataset resolution, and API error handling shared by
 * `attribute context edit` and `attribute context delete`.
 */

import type {
  AttributeContextDataset,
  AttributeContextDatasets,
  AttributeContextType,
  TraceItemAttributeValueType,
} from "../../../lib/api/traces.js";
import { sentry } from "../../../lib/app-identity.js";
import { isNotFoundApiError } from "../../../lib/api-client.js";
import {
  ATTRIBUTE_DATASETS,
  fetchAttributeView,
  findAttributeInEachDataset,
} from "../../../lib/attribute-details.js";
import {
  parseAttributeType,
  parseTypedAttributeKey,
} from "../../../lib/attribute-search.js";
import {
  choiceListParser,
  choiceParser,
} from "../../../lib/completion-target.js";
import {
  buildDatasetParser,
  datasetDisplayName,
} from "../../../lib/datasets.js";
import {
  ApiError,
  ResolutionError,
  ValidationError,
} from "../../../lib/errors.js";
import { parseFieldsList } from "../../../lib/formatters/json.js";
import { logger } from "../../../lib/logger.js";
import { withProgress } from "../../../lib/polling.js";
import { shellQuote } from "../../../lib/utils.js";
import { resolveAttributeNameAndType } from "../view.js";
import {
  contextProjectParam,
  type ResolvedContextTarget,
} from "./positional.js";

const log = logger.withTag("attribute.context");

/** Attribute types Sentry stores context for (never `array`). */
export const CONTEXT_TYPES = [
  "string",
  "number",
  "boolean",
] as const satisfies readonly AttributeContextType[];

/** `--dataset` values: the datasets `attribute list` and `view` cover. */
const DATASETS = buildDatasetParser(ATTRIBUTE_DATASETS);

/**
 * `--type`: the attribute's stored type, when it isn't in a typed key.
 * `array` parses here and is refused by {@link resolveContextAttribute},
 * which refuses it from a typed key too.
 */
export const CONTEXT_TYPE_FLAG = {
  kind: "parsed",
  parse: choiceParser(CONTEXT_TYPES, parseAttributeType),
  brief: `Attribute type: ${CONTEXT_TYPES.join(", ")} (string when omitted)`,
  optional: true,
} as const;

/** `--dataset`: repeatable, or a comma-separated list. */
export const CONTEXT_DATASET_FLAG = {
  kind: "parsed",
  parse: choiceListParser(DATASETS.names),
  brief: `Only these datasets: ${DATASETS.names.join(", ")} (default: every one the attribute is in)`,
  variadic: true,
  optional: true,
} as const;

/** The datasets as a non-empty list, or `undefined` when there are none. */
function toContextDatasets(
  datasets: readonly AttributeContextDataset[] | undefined,
): AttributeContextDatasets | undefined {
  const [first, ...rest] = datasets ?? [];
  return first ? [first, ...rest] : undefined;
}

/**
 * Normalize repeated and comma-separated `--dataset` values into a
 * deduplicated list of API dataset names.
 *
 * @returns The datasets, or `undefined` when the flag wasn't given
 * @throws {ValidationError} For an unknown dataset
 */
export function parseContextDatasets(
  values: readonly string[] | undefined,
): AttributeContextDatasets | undefined {
  return toContextDatasets([
    ...new Set((values ?? []).flatMap(parseFieldsList).map(DATASETS.parse)),
  ]);
}

/** How far back {@link findAttributeDatasets} looks for an attribute. */
const DATASET_LOOKUP_PERIOD = "90d";

/**
 * The datasets the attribute was stored in over the last 90 days, from
 * {@link fetchAttributeView}, in {@link ATTRIBUTE_DATASETS} order: the
 * default when `--dataset` isn't given.
 *
 * @param project - Project slug, or `"-1"` for every project
 * @returns The datasets, or `undefined` when no dataset has the attribute
 */
export async function findAttributeDatasets(
  org: string,
  attribute: ContextAttribute,
  project: string,
): Promise<AttributeContextDatasets | undefined> {
  const view = await fetchAttributeView(org, {
    attributeName: attribute.name,
    attributeType: attribute.type,
    key: attribute.key,
    project,
    statsPeriod: DATASET_LOOKUP_PERIOD,
  }).catch((error: unknown) => {
    if (isNotFoundApiError(error)) {
      log.debug("Attribute lookup returned 404", error);
      return;
    }
    throw error;
  });
  const found: readonly string[] = view?.attribute.datasets ?? [];
  return toContextDatasets(ATTRIBUTE_DATASETS.filter((d) => found.includes(d)));
}

/** One dataset's context, as `delete` shows it. */
export type OwnContext = {
  readonly dataset: AttributeContextDataset;
  readonly brief: string | null;
  readonly additionalContext: string | null;
  readonly examples: string[];
};

/**
 * The context the target has of its own for the attribute in each of
 * `datasets`: the project's, or for organization-wide context the
 * organization's. The attributes list shows a project's context over the
 * organization's and marks it `isProjectScoped`.
 *
 * @returns The datasets with context to delete, or `undefined` when the
 *   attribute wasn't stored in the last 90 days, so its context can't be read
 */
export async function findOwnContexts(
  org: string,
  attribute: ContextAttribute,
  target: ResolvedContextTarget,
  datasets: readonly AttributeContextDataset[],
): Promise<OwnContext[] | undefined> {
  const found = await findAttributeInEachDataset(org, {
    attributeName: attribute.name,
    attributeType: attribute.type,
    key: attribute.key,
    project: contextProjectParam(target),
    datasets: [...datasets],
    statsPeriod: DATASET_LOOKUP_PERIOD,
  });
  if (found.length === 0) {
    return;
  }
  return found.flatMap(({ dataset, match: { context } }) => {
    const own = target.project
      ? context?.isProjectScoped
      : context?.isCustom && !context.isProjectScoped;
    if (!(context && own)) {
      return [];
    }
    return {
      dataset,
      brief: context.brief ?? null,
      additionalContext: context.details?.join("\n") ?? null,
      examples: (context.examples ?? []).map(String),
    };
  });
}

/** The attribute a context command acts on. */
export type ContextAttribute = {
  /** Attribute name, sent as the endpoint's key */
  readonly name: string;
  /** The attribute's stored type */
  readonly type: AttributeContextType;
  /** The typed key the user passed, e.g. `tags[cart.total,number]` */
  readonly key: string | undefined;
  /** Whether the type is `string` only because nothing named one */
  readonly defaulted: boolean;
};

/**
 * Pick the attribute's name and type from what the user passed: a typed key
 * carries its type; otherwise `--type`, or `string`.
 *
 * @throws {ValidationError} When the typed key and `--type` disagree, or
 *   the attribute is an array, which Sentry stores no context for
 */
export function resolveContextAttribute(
  attribute: string,
  flagType: TraceItemAttributeValueType | undefined,
): ContextAttribute {
  const { name, type, defaulted } = resolveAttributeNameAndType(
    attribute,
    flagType,
  );
  if (type === "array") {
    throw new ValidationError(
      `${attribute} is an array attribute. Sentry stores context for ${CONTEXT_TYPES.join(", ")} attributes only.`,
      "type",
    );
  }
  const key = parseTypedAttributeKey(attribute) ? attribute : undefined;
  return { name, type, key, defaulted };
}

/** What a context request was for, to explain its errors. */
export type ContextRequest = {
  readonly target: ResolvedContextTarget;
  readonly attribute: ContextAttribute;
  readonly datasets: readonly AttributeContextDataset[];
};

/** `my-org/web`, or `my-org (all projects)` for organization-wide context. */
export function contextScopeLabel(target: ResolvedContextTarget): string {
  return target.project
    ? `${target.org}/${target.project}`
    : `${target.org} (all projects)`;
}

/**
 * The error for an attribute Sentry has no stored data for.
 *
 * @param where - Where it was looked for, e.g. `in my-org/web in the last 90 days`
 */
export function attributeNotFoundError(
  attribute: ContextAttribute,
  target: ResolvedContextTarget,
  where: string,
): ResolutionError {
  return new ResolutionError(
    `Attribute '${attribute.name}' (${attribute.type})`,
    `wasn't found ${where}`,
    sentry`attribute list ${target.org}/${target.project ?? ""} ${shellQuote(attribute.name)}`,
    attribute.defaulted
      ? ["It may not be a string attribute; pass --type number or boolean"]
      : [],
  );
}

/** The datasets by their user-facing names, e.g. `spans, metrics`. */
export function datasetsLabel(
  datasets: readonly AttributeContextDataset[],
): string {
  return datasets.map(datasetDisplayName).join(", ");
}

/**
 * Turn the context endpoint's errors into ones that say what to do. The
 * endpoint reports these only as status and text, so they are told apart
 * by Sentry's messages; anything else is rethrown as it is.
 */
function explainContextError(error: unknown, request: ContextRequest): unknown {
  if (!(error instanceof ApiError)) {
    return error;
  }
  const { target, attribute, datasets } = request;
  if (error.status === 404) {
    return new ApiError(
      `Attribute context isn't available for organization '${target.org}': it needs the data-browsing-attribute-context feature.`,
      404,
      error.detail,
      error.endpoint,
    );
  }
  if (error.status !== 400) {
    return error;
  }
  const detail = error.detail ?? "";
  // Sentry's message, e.g. "`http.url` is a reserved sentry attribute in spans"
  if (/is a reserved sentry attribute/i.test(detail)) {
    return new ValidationError(
      `${detail} Only custom attributes have context.`,
      "attribute",
    );
  }
  if (detail.includes("was not found in")) {
    return attributeNotFoundError(
      attribute,
      target,
      `in ${datasetsLabel(datasets)} data in ${contextScopeLabel(target)}`,
    );
  }
  const missingBrief = /A brief is required to create context for (\w+)/.exec(
    detail,
  );
  if (missingBrief?.[1]) {
    const others =
      datasets.length > 1
        ? " Or pass --dataset to edit only the datasets that already have context."
        : "";
    return new ValidationError(
      `'${attribute.name}' has no context in ${datasetDisplayName(missingBrief[1])} yet: pass a brief to create it.${others}`,
      "brief",
    );
  }
  return error;
}

/**
 * Send a context request behind a progress spinner, explaining its errors
 * (see {@link explainContextError}).
 */
export async function sendContextRequest<T>(
  progress: { readonly message: string; readonly json: boolean },
  request: ContextRequest,
  send: () => Promise<T>,
): Promise<T> {
  try {
    return await withProgress(progress, send);
  } catch (error) {
    throw explainContextError(error, request);
  }
}
