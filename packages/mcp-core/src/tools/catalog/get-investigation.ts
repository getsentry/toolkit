import { z } from "zod";
import type { InvestigationBlock } from "../../api-client/investigations";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import {
  clip,
  investigationSummaryOutputSchema,
  mapInvestigationSummary,
} from "../support/investigations";

const MAX_BLOCKS = 30;

const blockOutputSchema = z.object({
  kind: z.string(),
  title: z.string().optional(),
  text: z.string().optional(),
  query: z.string().optional(),
  result: z.string().optional(),
  outputStatus: z.string().optional(),
  source: z.string().optional(),
  finding: z.string().optional(),
});

export const getInvestigationOutputSchema =
  investigationSummaryOutputSchema.extend({
    description: z.string().optional(),
    question: z.string().optional(),
    blocks: z.array(blockOutputSchema),
    omittedBlocks: z.number().optional(),
  });

function mapBlock(
  block: InvestigationBlock,
): z.infer<typeof blockOutputSchema> {
  const header = { kind: block.kind, title: block.title || undefined };
  switch (block.kind) {
    case "query":
      return {
        ...header,
        query: clip(block.content),
        result: clip(block.output?.tableMarkdown),
        outputStatus: block.outputStatus,
      };
    case "embed":
      return {
        ...header,
        source: clip(block.embedSource || block.content),
        finding: clip(block.embedSummary),
      };
    default:
      return {
        ...header,
        text: clip(block.output?.markdown || block.content),
      };
  }
}

export default defineTool({
  name: "get_investigation",
  title: "Get Seer Investigation",
  access: ["inspect", "seer"],
  experimental: true,
  requiredScopes: ["org:read"],
  description:
    "Read a Seer investigation, its findings, saved queries and results, and what triggered it.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    investigationId: z
      .string()
      .trim()
      .regex(/^\d+$/)
      .describe("The numeric ID in /seer/investigations/{id}/."),
  },
  outputSchema: getInvestigationOutputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(
    { organizationSlug, investigationId, regionUrl },
    context: ServerContext,
  ) {
    setTargetTagsAndAttributes({ organizationSlug });
    const api = apiServiceFromContext(context, {
      regionUrl: regionUrl ?? undefined,
    });
    const investigation = await api.getInvestigation({
      organizationSlug,
      investigationId,
    });
    const blocks = investigation.blocks.slice(0, MAX_BLOCKS).map(mapBlock);
    return structuredResult({
      ...mapInvestigationSummary(
        investigation,
        api.getInvestigationUrl(organizationSlug, investigation.id),
        investigation.workflowReport?.status,
      ),
      description: clip(investigation.summaryDescription),
      question: clip(investigation.source?.prompt),
      blocks,
      omittedBlocks: investigation.blocks.length - blocks.length || undefined,
    });
  },
});
