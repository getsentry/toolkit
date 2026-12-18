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
  ApiValidationError,
  TraceItemAttributeTypeSchema,
  type TraceItemType,
} from "../../api-client";
import type { ServerContext } from "../../types";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { omitUndefined } from "../../internal/type-guards";
import { structuredResult } from "../../internal/tool-helpers/results";

const datasetSchema = z.enum(SEARCH_ATTRIBUTES_DATASETS);

const fieldErrorsSchema = z.record(
  z.string(),
  z.array(z.string()).or(z.string()),
);

export const updateAttributeOutputSchema = z.object({
  organizationSlug: z.string(),
  projectSlug: z
    .string()
    .nullable()
    .describe("Null when the context applies to the whole organization."),
  attributeKey: z.string(),
  attributeType: TraceItemAttributeTypeSchema.exclude(["array"]),
  datasetsWithoutContext: z
    .array(datasetSchema)
    .optional()
    .describe(
      "After a delete, the datasets that had no saved context, so there was nothing to delete in them.",
    ),
  contexts: z
    .array(
      z.object({
        dataset: datasetSchema,
        brief: z.string().nullable(),
        additionalContext: z.string().nullable(),
        examples: z.array(z.string()),
        dateCreated: z
          .string()
          .describe(
            "When the context was first saved. Within a second of dateUpdated when this call created it.",
          ),
        dateUpdated: z.string().describe("When the context was last saved."),
      }),
    )
    .describe(
      "The saved context for each dataset. A dataset keeps its stored value for any field the call left out.",
    ),
});

export default defineTool({
  name: "update_attribute",
  title: "Update Attribute",
  access: ["project-management"],
  requiredScopes: ["event:write"],
  experimental: true,
  includeInAccessDefinitions: false,
  description:
    "Set or delete the description, notes, and example values Sentry shows for a custom span, log, or metric attribute, for one project or the whole organization. Sentry-defined attributes can't be changed. Tags or attributes in other datasets cannot be changed using this tool. Always call search_attributes first, even when the user names the exact key, and use the key and type it returns.",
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
        "Delete the description, notes, and examples saved in these datasets. Use it only when the user wants the description removed, including when they ask to empty every field. To clear just the notes or examples, keep this false and send them empty.",
      ),
    datasets: z
      .array(z.enum(SEARCH_ATTRIBUTES_DATASETS))
      .nonempty("Pass at least one dataset in `datasets`.")
      .describe("Datasets the attribute context should be updated for."),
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
  undo: "self",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  outputSchema: updateAttributeOutputSchema,
  async handler(params, context: ServerContext) {
    const { organizationSlug, projectSlug, attributeKey, attributeType } =
      params;
    const isOrganizationWide = projectSlug === "all";

    setTargetTagsAndAttributes({
      organizationSlug,
      projectSlug: isOrganizationWide ? undefined : projectSlug,
    });

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });

    const [firstDataset, ...otherDatasets] = params.datasets.map(
      (dataset): TraceItemType =>
        dataset === "metrics" ? "tracemetrics" : dataset,
    );
    if (!firstDataset) {
      throw new Error("update_attribute received no datasets");
    }

    if (params.delete) {
      let deleteResponse;
      try {
        deleteResponse = await apiService.deleteTraceItemAttributeContext({
          organizationSlug,
          attributeKey,
          attributeType,
          datasets: [firstDataset, ...otherDatasets],
          project: isOrganizationWide ? "-1" : projectSlug,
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

      return structuredResult({
        organizationSlug,
        projectSlug: isOrganizationWide ? null : projectSlug,
        attributeKey,
        attributeType,
        datasetsWithoutContext: deleteResponse.missingDatasets?.map((dataset) =>
          dataset === "tracemetrics" ? "metrics" : dataset,
        ),
        contexts: [],
      });
    }

    try {
      const savedContexts = await apiService.updateTraceItemAttributeContext({
        organizationSlug,
        attributeKey,
        datasets: [firstDataset, ...otherDatasets],
        attributeType,
        project: isOrganizationWide ? "-1" : projectSlug,
        ...omitUndefined({
          brief: params.brief,
          additionalContext: params.additionalContext,
          examples: params.examples,
        }),
      });

      return structuredResult({
        organizationSlug,
        projectSlug: isOrganizationWide ? null : projectSlug,
        attributeKey,
        attributeType,
        contexts: savedContexts.map((saved) => ({
          // translate back to mcp familiar metrics dataset.
          dataset: datasetSchema.parse(
            saved.dataset === "tracemetrics" ? "metrics" : saved.dataset,
          ),
          brief: saved.brief,
          additionalContext: saved.additionalContext,
          examples: saved.examples,
          dateCreated: saved.dateCreated,
          dateUpdated: saved.dateUpdated,
        })),
      });
    } catch (error) {
      if (error instanceof ApiValidationError) {
        const fieldErrors = fieldErrorsSchema.safeParse(error.responseBody);
        if (fieldErrors.success) {
          // Sentry asks for a brief only when the save would create context.
          // Told just that, the model writes a description itself.
          if (params.brief === undefined && "brief" in fieldErrors.data) {
            throw new UserInputError(
              `\`${typeof fieldErrors.data["brief"] === "string" ? fieldErrors.data["brief"] : fieldErrors.data["brief"].join(" ")}\` Ask the user for a short description instead of writing one, then call update_attribute again with it as the brief.`,
            );
          }
          throw new UserInputError(
            Object.entries(fieldErrors.data)
              .map(
                ([field, messages]) =>
                  `${field === "detail" ? "" : `${field}: `}${typeof messages === "string" ? messages : messages.join(" ")}`,
              )
              .join("\n"),
          );
        }
      }
      throw error;
    }
  },
});
