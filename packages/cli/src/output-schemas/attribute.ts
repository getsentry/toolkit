/**
 * Output schemas of the `sentry attribute` commands.
 */

import { vListOrganizationTraceItemAttributesResponse } from "@sentry/api/valibot";
import {
  array,
  description,
  type InferOutput,
  object,
  optional,
  picklist,
  pipe,
  string,
} from "valibot";
import { TraceItemAttributeDetailsSchema } from "../types/sentry.js";

const sdkAttribute = vListOrganizationTraceItemAttributesResponse.item.entries;

/** The fields that identify an attribute key, shared by `list` and `view`. */
const attributeKeyFields = {
  name: pipe(string(), description("Attribute display name")),
  key: pipe(string(), description("Exact key for --query and --fields")),
  type: pipe(
    sdkAttribute.attributeType,
    description("string, number, boolean, or array"),
  ),
  source: pipe(
    sdkAttribute.attributeSource.pipe[0].entries.source_type,
    description("sentry (built in) or user (custom)"),
  ),
  aliases: optional(
    pipe(array(string()), description("Other names for the attribute")),
  ),
};

const attributeContextField = optional(
  pipe(
    sdkAttribute.context,
    description("Description, examples, unit, and deprecation"),
  ),
);

/**
 * One `attribute list` row, flattened from the API's attribute definition
 * so that `--fields` can select `key`, `type`, or `source` directly.
 */
export const AttributeListItemSchema = pipe(
  object({ ...attributeKeyFields, context: attributeContextField }),
  description("Attribute key"),
);
export type AttributeListItem = InferOutput<typeof AttributeListItemSchema>;

/** The fields `attribute view` documents: the basic details everyone gets. */
const attributeViewBasicFields = {
  ...attributeKeyFields,
  datasets: pipe(
    array(string()),
    description("Datasets the attribute was found in"),
  ),
  context: attributeContextField,
  org: pipe(string(), description("Organization slug")),
  project: pipe(string(), description("Project slug")),
};

/**
 * `attribute view` output as documented (`--help`, `--fields`, skill
 * references): flat like `attribute list --json`, basic details only.
 */
export const AttributeViewOutputSchema = pipe(
  object(attributeViewBasicFields),
  description("Attribute details"),
);

/**
 * Detailed-view fields. The docs list only the basic ones.
 */
const details = TraceItemAttributeDetailsSchema.entries;
const AttributeViewOutput = object({
  ...attributeViewBasicFields,
  stats: optional(details.stats),
  lastSeen: optional(details.lastSeen),
  changelog: details.changelog,
  details: picklist(["full", "basic"]),
  url: optional(string()),
});
export type AttributeViewOutput = InferOutput<typeof AttributeViewOutput>;
