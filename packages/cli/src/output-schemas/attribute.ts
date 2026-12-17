/**
 * Output schemas of the `sentry attribute` commands.
 */

import {
  vListOrganizationTraceItemAttributesResponse,
  vOrganizationTraceItemAttributeContextPut,
  vTraceItemAttributeContextPutResponse,
} from "@sentry/api/valibot";
import {
  array,
  boolean,
  description,
  type InferOutput,
  nullable,
  object,
  optional,
  pick,
  picklist,
  pipe,
  string,
} from "valibot";
import { TraceItemAttributeDetailsSchema } from "../types/sentry.js";
import { DryRunOutputField } from "./output.js";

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

/** Which attribute's context, and where it lives: shared by every `attribute context` command. */
const AttributeContextTargetFields = object({
  org: pipe(string(), description("Organization slug")),
  project: pipe(
    nullable(string()),
    description("Project slug, or null for organization-wide context"),
  ),
  attribute: pipe(string(), description("Attribute name")),
  type: pipe(
    vOrganizationTraceItemAttributeContextPut.entries.attributeType.pipe[0],
    description("The attribute's stored type"),
  ),
});
export type AttributeContextTargetOutput = InferOutput<
  typeof AttributeContextTargetFields
>;

/** One dataset's saved context, as Sentry returns it. */
const savedAttributeContext = vTraceItemAttributeContextPutResponse.options[0];

/** `attribute context brief`, `details`, and `examples` output: the context in each dataset after saving. */
export const AttributeContextSaveOutputSchema = pipe(
  object({
    ...AttributeContextTargetFields.entries,
    contexts: pipe(
      array(savedAttributeContext),
      description("The context in each dataset after saving"),
    ),
  }),
  description("Saved attribute context"),
);
export type AttributeContextSaveOutput = InferOutput<
  typeof AttributeContextSaveOutputSchema
>;

/** `attribute context delete` output. */
export const AttributeContextDeleteOutputSchema = pipe(
  object({
    ...AttributeContextTargetFields.entries,
    datasets: pipe(
      array(string()),
      description("Datasets the context was deleted from"),
    ),
    contexts: pipe(
      array(
        pick(savedAttributeContext, [
          "dataset",
          "brief",
          "additionalContext",
          "examples",
        ]),
      ),
      description(
        "The context in each dataset; empty when the attribute wasn't stored within retention period",
      ),
    ),
    deleted: pipe(boolean(), description("Whether the context was deleted")),
    dryRun: DryRunOutputField,
  }),
  description("Deleted attribute context"),
);
export type AttributeContextDeleteOutput = InferOutput<
  typeof AttributeContextDeleteOutputSchema
>;
