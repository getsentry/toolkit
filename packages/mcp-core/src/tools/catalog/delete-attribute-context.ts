import { z } from "zod";
import {
  ApiValidationError,
  TraceItemAttributeTypeSchema,
  type TraceItemType,
} from "../../api-client";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamProjectSlugOrAll,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { SEARCH_ATTRIBUTES_DATASETS } from "../support/search-attributes/config";

export const deleteAttributeContextOutputSchema = z.object({
  organizationSlug: z.string(),
  projectSlug: z
    .string()
    .nullable()
    .describe("Null when the context applied to the whole organization."),
  attributeKey: z.string(),
  attributeType: TraceItemAttributeTypeSchema.exclude(["array"]),
  deletedDatasets: z
    .array(z.enum(SEARCH_ATTRIBUTES_DATASETS))
    .describe("The datasets the context was deleted from."),
  datasetsWithoutContext: z
    .array(z.enum(SEARCH_ATTRIBUTES_DATASETS))
    .optional()
    .describe("The datasets that had no saved contexts to delete."),
});

export default defineTool({
  name: "delete_attribute_context",
  title: "Delete Attribute Context",
  access: ["project-management"],
  requiredScopes: ["event:write"],
  experimental: true,
  includeInAccessDefinitions: false,
  description:
    "Delete the description, notes, and example values saved for a custom span, log, or metric attribute, for one project or the whole organization. Use it to remove the description or empty everything; to clear only the notes or examples, use update_attribute. The attribute and its data stay. Always call search_attributes first, even when the user names the exact key, and use the key and type it returns.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlugOrAll.describe(
      "The project to delete the context from, or lowercase `all` for the organization-wide context.",
    ),
    datasets: z
      .array(z.enum(SEARCH_ATTRIBUTES_DATASETS))
      .nonempty("Pass at least one dataset in `datasets`.")
      .describe("Datasets to delete the attribute context from."),
    attributeKey: z
      .string()
      .trim()
      .min(1)
      .describe("The attribute key, exactly as search_attributes returns it."),
    attributeType: TraceItemAttributeTypeSchema.exclude(["array"], {
      error: "Sentry can't store context for array attributes.",
    }).describe(
      "The type search_attributes returned for this key. Never guess it: the same key can exist with more than one type, and each is a separate attribute. If search_attributes returns more than one, ask the user which one to change.",
    ),
  },
  undo: { tool: "update_attribute" },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  outputSchema: deleteAttributeContextOutputSchema,
  async handler(params, context: ServerContext) {
    const { organizationSlug, projectSlug, attributeKey, attributeType } =
      params;
    const isOrganizationWide = projectSlug === "all";

    setTargetTagsAndAttributes({
      organizationSlug,
      projectSlug: isOrganizationWide ? undefined : projectSlug,
    });

    const [firstDataset, ...otherDatasets] = params.datasets.map(
      (dataset): TraceItemType =>
        dataset === "metrics" ? "tracemetrics" : dataset,
    );
    if (!firstDataset) {
      throw new Error("delete_attribute_context received no datasets");
    }

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });

    try {
      const { missingDatasets } =
        await apiService.deleteTraceItemAttributeContext({
          organizationSlug,
          attributeKey,
          attributeType,
          datasets: [firstDataset, ...otherDatasets],
          project: isOrganizationWide ? "-1" : projectSlug,
        });

      const datasetsWithoutContext = missingDatasets?.map((dataset) =>
        dataset === "tracemetrics" ? "metrics" : dataset,
      );

      return structuredResult({
        organizationSlug,
        projectSlug: isOrganizationWide ? null : projectSlug,
        attributeKey,
        attributeType,
        deletedDatasets: params.datasets.filter(
          (dataset) => !datasetsWithoutContext?.includes(dataset),
        ),
        datasetsWithoutContext,
      });
    } catch (error) {
      if (error instanceof ApiValidationError) {
        const sentryMessage = z
          .object({ detail: z.string() })
          .safeParse(error.responseBody);
        if (sentryMessage.success) {
          throw new UserInputError(sentryMessage.data.detail);
        }
      }
      throw error;
    }
  },
});
