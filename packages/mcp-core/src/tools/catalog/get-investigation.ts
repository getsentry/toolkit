import { z } from "zod";
import { ApiNotFoundError, UserInputError } from "../../api-client";
import type { Investigation } from "../../api-client/types";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { isPlainObject } from "../../internal/type-guards";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

const investigationBlockOutputSchema = z.object({
  id: z.string(),
  kind: z
    .string()
    .describe(
      "`text` for Markdown, `query` for a data query, or `embed` for a widget.",
    ),
  title: z.string(),
  text: z
    .string()
    .describe(
      "The latest Markdown of a text block, or the query of a query block.",
    ),
  finding: z
    .string()
    .nullable()
    .describe("What a widget block found, and its source."),
  outputStatus: z
    .string()
    .describe("`available`, `notRun`, or the status of the latest run."),
});

export const getInvestigationOutputSchema = z.object({
  organizationSlug: z.string(),
  investigationId: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  summaryDescription: z.string().nullable(),
  status: z.string().describe("`active` or `archived`."),
  workflowStatus: z
    .string()
    .nullable()
    .describe("The status of Seer's latest run on the investigation."),
  dateCreated: z.string(),
  dateUpdated: z.string(),
  url: z.string(),
  blocks: z.array(investigationBlockOutputSchema),
});

type InvestigationBlockOutput = z.infer<typeof investigationBlockOutputSchema>;

function blockText(block: Investigation["blocks"][number]): string {
  const markdown = isPlainObject(block.output)
    ? block.output["markdown"]
    : undefined;
  return block.kind === "text" && typeof markdown === "string"
    ? markdown
    : block.content;
}

function mapBlock(
  block: Investigation["blocks"][number],
): InvestigationBlockOutput {
  return {
    id: block.id,
    kind: block.kind,
    title: block.title,
    text: blockText(block),
    finding: block.embedSummary ?? null,
    outputStatus: block.outputStatus,
  };
}

export default defineTool({
  name: "get_investigation",
  title: "Get Investigation",
  skills: ["inspect", "seer"],
  requiredScopes: ["org:read"],
  requiredFeatures: ["investigations"],
  description:
    "Get one Seer investigation by ID: its title, summary, run status, and findings, block by block. Use it for an investigation link from Sentry, Slack, or an automation.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    investigationId: z
      .string()
      .trim()
      .regex(/^\d+$/, "Must be a numeric investigation ID.")
      .describe(
        "The numeric investigation ID, such as `42` in `/seer/investigations/42/`.",
      ),
  },
  outputSchema: getInvestigationOutputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    const { organizationSlug, investigationId } = params;
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    setTargetTagsAndAttributes({ organizationSlug });

    let investigation: Investigation;
    try {
      investigation = await apiService.getInvestigation({
        organizationSlug,
        investigationId,
      });
    } catch (error) {
      // Sentry answers 404 for a missing investigation and for an
      // organization without investigations alike.
      if (error instanceof ApiNotFoundError) {
        throw new UserInputError(
          `Investigation ${investigationId} was not found in organization '${organizationSlug}'. Check the ID, and that the organization has Seer investigations.`,
          { cause: error },
        );
      }
      throw error;
    }

    return structuredResult({
      organizationSlug,
      investigationId: investigation.id,
      title: investigation.title,
      summary: investigation.summary,
      summaryDescription: investigation.summaryDescription,
      status: investigation.status,
      workflowStatus: investigation.workflowStatus ?? null,
      dateCreated: investigation.dateCreated,
      dateUpdated: investigation.dateUpdated,
      url: apiService.getInvestigationUrl(organizationSlug, investigation.id),
      blocks: [...investigation.blocks]
        .sort((a, b) => a.position - b.position)
        .map(mapBlock),
    });
  },
});
