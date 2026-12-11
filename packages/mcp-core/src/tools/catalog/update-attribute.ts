import { z } from "zod";
import { UserInputError } from "../../errors";
import { defineTool } from "../../internal/tool-helpers/define";
import {
  ParamOrganizationSlug,
  ParamProjectSlugOrAll,
  ParamRegionUrl,
} from "../../schema";
import { SEARCH_ATTRIBUTES_DATASETS } from "../support/search-attributes/config";
import {
  TraceItemAttributeSourceSchema,
  TraceItemAttributeTypeSchema,
} from "../../api-client";

export default defineTool({
  name: "update_attribute",
  title: "Update Attribute",
  skills: ["project-management"],
  requiredScopes: ["event:write"],
  experimental: true,
  includeInSkillDefinitions: false,
  description:
    "Set the description, notes, and example values Sentry shows for a custom span, log, or metric attribute, for one project or the whole organization. Sentry-defined attributes can't be changed. Find the attribute's exact key, type and source with search_attributes first.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlugOrAll.describe(
      "The project to set the context in, or lowercase `all` for the whole organization.",
    ),
    dataset: z
      .enum(SEARCH_ATTRIBUTES_DATASETS)
      .describe("Dataset the attribute belongs to."),
    attributeKey: z
      .string()
      .trim()
      .min(1)
      .describe("The attribute key, exactly as search_attributes returns it."),
    attributeType: TraceItemAttributeTypeSchema.describe(
      "The attribute's stored type, as search_attributes returns it.",
    ),
    attributeSource: TraceItemAttributeSourceSchema.shape.source_type.describe(
      "The attribute source, as search_attributes returns it.",
    ),
    brief: z
      .string()
      .trim()
      .min(1)
      .max(280)
      .describe("A short description of what the attribute holds."),
    additionalContext: z
      .string()
      .trim()
      .optional()
      .describe(
        "Longer notes about the attribute. Omit to keep the stored notes.",
      ),
    examples: z
      .array(z.string())
      .optional()
      .describe(
        "Example values of the attribute. Omit to keep the stored examples.",
      ),
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  async handler() {
    throw new UserInputError("update_attribute is not available yet.");
  },
});
