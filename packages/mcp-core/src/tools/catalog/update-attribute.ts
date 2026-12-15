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
  ApiNotFoundError,
  ApiValidationError,
  TraceItemAttributeTypeSchema,
} from "../../api-client";
import type { ServerContext } from "../../types";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { omitUndefined } from "../../internal/type-guards";
import { structuredResult } from "../../internal/tool-helpers/results";
import type { EventsApiDataset } from "../../utils/events-datasets";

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
  skills: ["project-management"],
  requiredScopes: ["event:write"],
  experimental: true,
  includeInSkillDefinitions: false,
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
        "Whether the context should be deleted (or all fields empty) or not",
      ),
    datasets: z
      .array(z.enum(SEARCH_ATTRIBUTES_DATASETS))
      .describe("Datasets the attribute context should be updated for."),
    attributeKey: z
      .string()
      .trim()
      .min(1)
      .describe("The attribute key, exactly as search_attributes returns it."),
    attributeType: TraceItemAttributeTypeSchema.describe(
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

    if (params.delete) {
      throw new UserInputError(
        "update_attribute does not support context deletion yet.",
      );
    }

    if (attributeType === "array") {
      throw new UserInputError(
        "Sentry can't store context for array attributes.",
      );
    }

    const [firstDataset, ...otherDatasets] = params.datasets.map(
      (dataset): TraceItemEndpointDataset =>
        dataset === "metrics" ? "tracemetrics" : dataset,
    );
    if (!firstDataset) {
      throw new UserInputError("Pass at least one dataset in `datasets`.");
    }

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });

    let savedContexts;
    try {
      savedContexts = await apiService.updateTraceItemAttributeContext({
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
    } catch (error) {
      if (error instanceof ApiNotFoundError && !error.detail) {
        throw new ApiNotFoundError(
          "This organization can't store attribute context. Context editing is not enabled for this organization OR this organization does not have traces, logs or metrics set up.",
        );
      }
      if (error instanceof ApiValidationError) {
        const fieldErrors = fieldErrorsSchema.safeParse(error.responseBody);
        if (fieldErrors.success) {
          // Sentry asks for a brief only when the save would create context.
          // Told just that, the model writes a description itself.
          if (params.brief === undefined && "brief" in fieldErrors.data) {
            throw new UserInputError(
              `\`${attributeKey}\` has no description yet, and Sentry needs one before it can save notes or examples. Ask the user for a short description instead of writing one, then call update_attribute again with it as the brief.`,
            );
          }
          throw new UserInputError(
            Object.entries(fieldErrors.data)
              .map(
                ([field, messages]) =>
                  `${field === "details" ? "" : `${field}: `}${typeof messages === "string" ? messages : messages.join(" ")} ${field === "brief" ? "If the `brief` is missing, ask the user to provide a brief description that you can use and then run update_attribute again with that brief." : ""}`,
              )
              .join("\n"),
          );
        }
      }

      throw error;
    }

    // add error handling and success booleans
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
  },
});

export type TraceItemEndpointDataset = Exclude<
  EventsApiDataset,
  "errors" | "profiles"
>;
