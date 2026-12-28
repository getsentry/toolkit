import { z } from "zod";
import type {
  TraceItemAttribute,
  TraceItemAttributeDetails,
} from "../../../api-client";
import { normalizeEventsDataset } from "../../../utils/events-datasets";
import {
  BASE_COMMON_FIELDS,
  DATASET_FIELDS,
  RECOMMENDED_FIELDS,
} from "../search-events/config";
import type { AttributeMatches } from "./agent";
import {
  SEARCH_ATTRIBUTES_DATASETS,
  type SearchAttributesDataset,
} from "./config";

const DATASET_LABELS: Record<
  SearchAttributesDataset,
  { noun: string; associatedTool: string }
> = {
  spans: { noun: "span attributes", associatedTool: "search_traces" },
  logs: { noun: "log attributes", associatedTool: "search_logs" },
  metrics: { noun: "metric attributes", associatedTool: "search_metrics" },
};

// Not the API client's changelog schema: its transform can't be turned into
// the JSON Schema that tools/list advertises.
const changelogEntryOutputSchema = z.object({
  version: z
    .string()
    .describe("The Sentry conventions release that made the change."),
  description: z.string().optional(),
  prs: z
    .array(z.number())
    .optional()
    .describe("Pull request numbers in Sentry's conventions repository."),
});

const attributeOutputSchema = z.object({
  key: z
    .string()
    .describe(
      "The exact key to use with search_traces, search_logs, or search_metrics.",
    ),
  name: z
    .string()
    .describe("The user facing name of the attribute in the Sentry product"),
  type: z.enum(["string", "number", "boolean", "array"]),
  source: z.enum(["sentry", "user"]),
  description: z.string().nullable(),
  examples: z.array(z.union([z.string(), z.number(), z.boolean()])),
  aliases: z.array(z.string()),
  deprecated: z.boolean(),
  replacementKey: z
    .string()
    .nullable()
    .describe("The key that replaces this one, when it's deprecated."),
});

const attributeDetailedOutputSchema = attributeOutputSchema.extend({
  isInOtel: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      "True when this Sentry convention is also an OpenTelemetry semantic convention.",
    ),
  hasCustomDescription: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      "True when someone in the organization wrote the description, rather than Sentry.",
    ),
  changelog: z
    .array(changelogEntryOutputSchema)
    .nullable()
    .optional()
    .describe(
      "Changes to the attribute's Sentry convention, newest first. Null when unknown.",
    ),
  lastSeen: z
    .string()
    .nullable()
    .optional()
    .describe(
      "With matches, when the attribute was last seen within period, in any dataset.",
    ),
  datasets: z
    .array(z.string())
    .nullable()
    .optional()
    .describe("All datasets the attribute is used in"),
  unit: z
    .string()
    .nullable()
    .optional()
    .describe("Unit of measurement for numeric attributes"),
});

export const searchAttributesOutputSchema = z.object({
  dataset: z.enum(SEARCH_ATTRIBUTES_DATASETS),
  period: z.string(),
  query: z.string().nullable(),
  resultType: z
    .enum(["list", "matches"])
    .describe(
      "list: the dataset's attributes. matches: the attributes that answer query.",
    ),
  best: attributeDetailedOutputSchema
    .nullable()
    .describe("With matches, the one key that clearly answers query, if any."),
  attributes: z
    .array(attributeOutputSchema)
    .describe(
      "With list, the attributes shown. With matches, the other candidates, most relevant first.",
    ),
  totalAttributes: z
    .number()
    .int()
    .describe("How many attributes this result was picked from, before limit."),
  presentationHint: z
    .string()
    .nullable()
    .describe("How best to present this data."),
  notes: z.array(z.string()),
});

export type SearchAttributesOutput = z.output<
  typeof searchAttributesOutputSchema
>;

type AttributeOutput = z.output<typeof attributeOutputSchema>;
type AttributeDetailedOutput = z.output<typeof attributeDetailedOutputSchema>;

interface ResultSettings {
  dataset: SearchAttributesDataset;
  period: string;
  mayBeIncomplete?: boolean | undefined;
}

export const KEY_CAP_NOTE =
  "Sentry returns at most about 1,000 keys of each type, sorted by name, and this dataset reached that limit, so keys that sort later may have been missed.";

/**
 * The dataset's attributes, recommended keys first. Also the fallback when the
 * AI can't match `query`, with `fallbackNote` saying why.
 */
export function buildListResult({
  dataset,
  period,
  query,
  attributes,
  limit,
  fallbackNote,
  mayBeIncomplete,
}: ResultSettings & {
  query: string | null;
  attributes: TraceItemAttribute[];
  limit: number;
  fallbackNote?: string | undefined;
}): SearchAttributesOutput {
  const { noun, associatedTool } = DATASET_LABELS[dataset];
  const shown = sortAttributes(attributes, dataset).slice(0, limit);
  const notes = fallbackNote ? [fallbackNote] : [];
  if (attributes.length === 0) {
    notes.push(...noneSeenNotes(noun, period));
  } else {
    // A query only reaches this list when matching couldn't run, which
    // fallbackNote explains, so the list is not a search result.
    if (!query) {
      notes.push(
        "There is no pagination. Input a `query` to narrow down your search.",
      );
    }
    notes.push(
      ...(mayBeIncomplete ? [KEY_CAP_NOTE] : []),
      `Use a key with \`${associatedTool}\` to query its values.`,
    );
  }
  return {
    dataset,
    period,
    query,
    resultType: "list",
    best: null,
    attributes: shown.map(toAttributeOutput),
    totalAttributes: attributes.length,
    presentationHint:
      shown.length > 0
        ? "A table works well here, with each attribute's type, description, examples, whether it's added by Sentry, and, for deprecated attributes, what replaces them."
        : null,
    notes,
  };
}

type AttributeWithDetails = TraceItemAttribute &
  Partial<TraceItemAttributeDetails>;

// The attribute's own fields win, so details only fill in what it doesn't have,
// except `context`, where the details' version wins when there is one.
function appendAttributeDetail(
  attribute: TraceItemAttribute,
  attributeDetails: TraceItemAttributeDetails | undefined,
): AttributeWithDetails {
  return {
    ...attribute,
    ...(attributeDetails?.context && { context: attributeDetails.context }),
    changelog: attributeDetails?.changelog ?? [],
    lastSeen: attributeDetails?.lastSeen ?? null,
    datasets: attributeDetails?.datasets ?? [],
  };
}

/** An optional best match, then the other candidates. */
export function buildFindResult({
  dataset,
  period,
  query,
  matches,
  bestMatchAttributeDetails,
  totalAttributes,
  mayBeIncomplete,
  apiNotes,
  canEditAttributes,
}: ResultSettings & {
  query: string;
  matches: AttributeMatches;
  bestMatchAttributeDetails: TraceItemAttributeDetails | undefined;
  totalAttributes: number;
  apiNotes?: string[];
  canEditAttributes: boolean;
}): SearchAttributesOutput {
  const { noun, associatedTool } = DATASET_LABELS[dataset];
  const { best, candidates } = matches;
  const bestDetails: AttributeWithDetails | undefined = best
    ? appendAttributeDetail(best, bestMatchAttributeDetails)
    : undefined;
  let notes: string[];
  if (totalAttributes === 0) {
    notes = noneSeenNotes(noun, period);
  } else if (!best && candidates.length === 0) {
    notes = [
      `None of the ${noun} searched match this query.`,
      "Try another `query`, or omit `query` to list every attribute.",
    ];
  } else {
    notes = [];
    // Sentry stores one name per type, so `x` and `tags[x,number]` are two
    // attributes. Agents otherwise pick the key that matches the name exactly.
    const matched = best ? [best, ...candidates] : candidates;
    for (const name of new Set(matched.map((attribute) => attribute.name))) {
      const sameName = matched.filter((attribute) => attribute.name === name);
      if (sameName.length > 1) {
        notes.push(
          `\`${name}\` names ${sameName.length} separate attributes: ${sameName.map(({ key, type }) => `\`${key}\` (${type})`).join(", ")}.`,
        );
      }
    }
    if (canEditAttributes && notes.length > 0) {
      notes.push(
        "Before using `update_attribute` or `delete_attribute_context` on attributes that share a name, don't pick one yourself: unless the request says which, ask the user.",
      );
    }
    notes.push(`Use a key with \`${associatedTool}\` to query its values.`);
  }
  if (mayBeIncomplete) notes.push(KEY_CAP_NOTE);
  if (apiNotes) notes.push(...apiNotes);
  return {
    dataset,
    period,
    query,
    resultType: "matches",
    best: bestDetails ? toAttributeDetailedOutput(bestDetails) : null,
    attributes: candidates.map(toAttributeOutput),
    totalAttributes,
    presentationHint: best
      ? "Separate the best result from the rest of the candidates for clarity."
      : candidates.length > 0
        ? "A table works well to display all the information given about the candidates."
        : null,
    notes,
  };
}

function noneSeenNotes(noun: string, period: string): string[] {
  return [
    `No ${noun} were seen in the last ${period}.`,
    "Try a longer `period` or a different `dataset`.",
  ];
}

function toAttributeOutput({
  key,
  name,
  type,
  attributeSource,
  secondaryAliases,
  context,
}: TraceItemAttribute): AttributeOutput {
  const description = flatten(context?.brief) || null;
  return {
    key,
    name,
    type,
    source: attributeSource.source_type,
    description: description,
    examples: context?.examples ?? [],
    aliases: secondaryAliases ?? [],
    deprecated: context?.isDeprecated ?? false,
    replacementKey: context?.replacementAttribute ?? null,
  };
}

function toAttributeDetailedOutput(
  attribute: AttributeWithDetails,
): AttributeDetailedOutput {
  return {
    ...toAttributeOutput(attribute),
    isInOtel: attribute.context?.isInOtel ?? null,
    hasCustomDescription: attribute.context?.isCustom ?? null,
    changelog: attribute.changelog ?? null,
    lastSeen: attribute.lastSeen ?? null,
    datasets: attribute.datasets ?? null,
    unit: attribute.context?.unit ?? null,
  };
}

/**
 * Search events' recommended fields first, then the rest. Both sort by key so
 * related attributes (http.*, db.*) stay together.
 */
function sortAttributes(
  attributes: TraceItemAttribute[],
  dataset: SearchAttributesDataset,
): TraceItemAttribute[] {
  const recommended = getRecommendedKeysByDataset(dataset);
  const group = ({ key }: TraceItemAttribute) => (recommended.has(key) ? 0 : 1);
  return [...attributes].sort(
    (a, b) => group(a) - group(b) || a.key.localeCompare(b.key),
  );
}

export function getRecommendedKeysByDataset(dataset: SearchAttributesDataset) {
  return new Set([
    ...RECOMMENDED_FIELDS[normalizeEventsDataset(dataset)].basic,
    ...Object.keys(DATASET_FIELDS[normalizeEventsDataset(dataset)]),
    ...Object.keys(BASE_COMMON_FIELDS),
  ]);
}

export function flatten(text: string | undefined): string {
  return text?.replace(/\s+/g, " ").trim() ?? "";
}
