/**
 * Flags, attribute and dataset resolution, and API error handling shared by
 * the `attribute context` commands.
 */

import { vOrganizationTraceItemAttributeContextPut } from "@sentry/api/valibot";
import {
  type AttributeContextDataset,
  type AttributeContextDatasets,
  type AttributeContextType,
  TRACE_LOOKUP_FALLBACK_STATS_PERIOD,
  type TraceItemAttributeValueType,
} from "../../../lib/api/traces.js";
import { sentry } from "../../../lib/app-identity.js";
import {
  ATTRIBUTE_DATASET_PARSER as DATASETS,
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
import { datasetDisplayName, datasetsLabel } from "../../../lib/datasets.js";
import {
  ApiError,
  type ResolutionError,
  ValidationError,
} from "../../../lib/errors.js";
import { contextScopeLabel } from "../../../lib/formatters/attribute.js";
import { parseFieldsList } from "../../../lib/formatters/json.js";
import { withProgress } from "../../../lib/polling.js";
import { shellQuote } from "../../../lib/utils.js";
import type {
  AttributeContextDeleteOutput,
  AttributeContextTargetOutput,
} from "../../../output-schemas/attribute.js";
import {
  attributeNotFoundError,
  resolveAttributeNameAndType,
} from "../view.js";
import {
  contextProjectParam,
  type ResolvedContextTarget,
} from "./positional.js";

/** Attribute types Sentry stores context for (never `array`). */
export const CONTEXT_TYPES: readonly AttributeContextType[] =
  vOrganizationTraceItemAttributeContextPut.entries.attributeType.pipe[0]
    .options;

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
export function toContextDatasets(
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

/** How far back the lookups look for an attribute. */
export const DATASET_LOOKUP_PERIOD = TRACE_LOOKUP_FALLBACK_STATS_PERIOD;

/**
 * The datasets the attribute was stored in over {@link DATASET_LOOKUP_PERIOD}, from
 * {@link fetchAttributeView}, in {@link ATTRIBUTE_DATASETS} order: the
 * default when `--dataset` isn't given.
 *
 * @returns The datasets, or `undefined` when no dataset has the attribute
 */
export async function findAttributeDatasets(
  target: ResolvedContextTarget,
  attribute: ContextAttribute,
): Promise<AttributeContextDatasets | undefined> {
  const view = await fetchAttributeView(target.org, {
    attributeName: attribute.name,
    attributeType: attribute.type,
    key: attribute.key,
    project: contextProjectParam(target),
    statsPeriod: DATASET_LOOKUP_PERIOD,
  });
  const found: readonly string[] = view?.attribute.datasets ?? [];
  return toContextDatasets(ATTRIBUTE_DATASETS.filter((d) => found.includes(d)));
}

/** One dataset's context, as `delete` shows it. */
export type OwnContext = AttributeContextDeleteOutput["contexts"][number] & {
  readonly dataset: AttributeContextDataset;
};

/**
 * The context the target has of its own for the attribute in each of
 * `datasets`: the project's, or for organization-wide context the
 * organization's. The attributes list shows a project's context over the
 * organization's and marks it `isProjectScoped`.
 *
 * @returns The datasets with context to delete, or `undefined` when the
 *   attribute wasn't stored in {@link DATASET_LOOKUP_PERIOD}, so its context
 *   can't be read
 */
export async function findOwnContexts(
  target: ResolvedContextTarget,
  attribute: ContextAttribute,
  datasets: readonly AttributeContextDataset[],
): Promise<OwnContext[] | undefined> {
  const found = await findAttributeInEachDataset(target.org, {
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

/** The output fields both commands share: which attribute, and where. */
export function contextTargetOutput(
  target: ResolvedContextTarget,
  attribute: ContextAttribute,
): AttributeContextTargetOutput {
  return {
    org: target.org,
    project: target.project ?? null,
    attribute: attribute.name,
    type: attribute.type,
  };
}

/** {@link attributeNotFoundError} for a context target. */
export function contextAttributeNotFoundError(
  attribute: ContextAttribute,
  target: ResolvedContextTarget,
  where: string,
): ResolutionError {
  return attributeNotFoundError(
    attribute,
    where,
    sentry`attribute list ${target.org}/${target.project ?? ""} ${shellQuote(attribute.name)}`,
    CONTEXT_TYPES,
  );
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
  // Sentry's message when `details` or `examples` would create context, e.g.
  // "A brief is required to create context for logs." Sentry saves every
  // dataset or none, so nothing was saved.
  const needsBrief = /brief is required to create context for (\w+)/i.exec(
    detail,
  );
  if (needsBrief) {
    const dataset = datasetDisplayName(needsBrief[1] ?? "");
    const typeFlag =
      attribute.key || attribute.defaulted ? "" : ` --type ${attribute.type}`;
    return new ValidationError(
      `${attribute.name} has no context in ${dataset} in ${contextScopeLabel(target)} yet, so nothing was saved. ` +
        `Give it a brief first: ${sentry`attribute context brief ${target.org}/${target.project ?? ""} ${shellQuote(attribute.key ?? attribute.name)} <brief>${typeFlag}`}. ` +
        "Or use --dataset to save only where it has context.",
      "attribute",
    );
  }
  if (detail.includes("was not found in")) {
    return contextAttributeNotFoundError(
      attribute,
      target,
      `in ${datasetsLabel(datasets)} data in ${contextScopeLabel(target)}`,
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
