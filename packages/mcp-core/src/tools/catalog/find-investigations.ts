import { z } from "zod";
import { INVESTIGATION_TRIGGER_FILTERS } from "../../api-client/investigations";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamCursor,
  ParamOrganizationSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import {
  investigationSummaryOutputSchema,
  mapInvestigationSummary,
} from "../support/investigations";

export const findInvestigationsOutputSchema = z.object({
  investigations: z.array(
    investigationSummaryOutputSchema.extend({
      dateUpdated: z.string().optional(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

export default defineTool({
  name: "find_investigations",
  title: "Find Seer Investigations",
  access: ["inspect", "seer"],
  experimental: true,
  requiredScopes: ["org:read"],
  description:
    "List Seer investigations by most recent update, optionally filtering by title and trigger. Pass a result's id as investigationId to get_investigation to read the findings.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    titleQuery: z
      .string()
      .trim()
      .nullable()
      .default(null)
      .describe("Match part of the title, ignoring case."),
    trigger: z
      .enum(INVESTIGATION_TRIGGER_FILTERS)
      .nullable()
      .default(null)
      .describe(
        "What started the investigation. Use `me` for your own or `user` for any user.",
      ),
    archived: z
      .boolean()
      .default(false)
      .describe("List archived investigations instead of active ones."),
    limit: z.number().int().positive().max(100).default(10),
    cursor: ParamCursor.nullable().default(null),
  },
  outputSchema: findInvestigationsOutputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    const { organizationSlug } = params;
    setTargetTagsAndAttributes({ organizationSlug });
    const api = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const { investigations, nextCursor } = await api.listInvestigations({
      organizationSlug,
      query: params.titleQuery ?? undefined,
      trigger: params.trigger ?? undefined,
      archived: params.archived,
      limit: params.limit,
      cursor: params.cursor ?? undefined,
    });
    return structuredResult({
      investigations: investigations.map((investigation) => ({
        ...mapInvestigationSummary(
          investigation,
          api.getInvestigationUrl(organizationSlug, investigation.id),
        ),
        dateUpdated: investigation.dateUpdated ?? undefined,
      })),
      nextCursor,
    });
  },
});
