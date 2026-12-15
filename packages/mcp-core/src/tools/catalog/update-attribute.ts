import { z } from "zod";
import { UserInputError } from "../../errors";
import { defineTool } from "../../internal/tool-helpers/define";
import {
  ParamOrganizationSlug,
  ParamProjectSlugOrAll,
  ParamRegionUrl,
} from "../../schema";
import { SEARCH_ATTRIBUTES_DATASETS } from "../support/search-attributes/config";
import { TraceItemAttributeTypeSchema } from "../../api-client";

export default defineTool({
  name: "update_attribute",
  title: "Update Attribute",
  skills: ["project-management"],
  requiredScopes: ["event:write"],
  experimental: true,
  includeInSkillDefinitions: false,
  description:
    "Set or delete the description, notes, and example values Sentry shows for a custom span, log, or metric attribute, for one project or the whole organization. Sentry-defined attributes can't be changed. Tags or attributes in other datasets cannot be changed using this tool. Find the attribute's exact key, type and source with search_attributes first.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlugOrAll.describe(
      "The project to set the context in, or lowercase `all` for the whole organization.",
    ),
    delete: z
      .boolean()
      .default(false)
      .describe(
        "Whether the context should be deleted (or all fields empty) or not",
      ),
    // NOTE for future: remember to map `metrics` to `tracemetrics` when passing to endpoint
    datasets: z
      .array(z.enum(SEARCH_ATTRIBUTES_DATASETS))
      .describe("Datasets the attribute context should be updated for."),
    attributeKey: z
      .string()
      .trim()
      .min(1)
      .describe("The attribute key, exactly as search_attributes returns it."),
    attributeType: TraceItemAttributeTypeSchema.describe(
      "The attribute's stored type, as search_attributes returns it.",
    ),
    brief: z
      .string()
      .trim()
      .min(1)
      .max(280)
      .optional()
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
