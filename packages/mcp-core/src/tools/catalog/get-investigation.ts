import { z } from "zod";
import {
  type InvestigationBlock,
  InvestigationTriggerSchema,
} from "../../api-client/investigations";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

export const MAX_INVESTIGATION_BLOCKS = 32;

const MAX_FIELD_CHARS = 4000;

const blockOutputSchema = z.object({
  kind: z.string(),
  title: z.string().optional(),
  generationPrompt: z.string().optional(),
  staleAt: z
    .string()
    .optional()
    .describe("When inputs changed, making any saved output stale."),
  content: z.string().optional(),
  output: z
    .object({
      markdown: z.string().optional(),
      tableMarkdown: z.string().optional(),
    })
    .optional(),
  outputStatus: z.string().optional(),
  embed: z.object({ name: z.string() }).optional(),
  embedSource: z.string().optional(),
  embedSummary: z.string().optional(),
});

export const getInvestigationOutputSchema = z.object({
  investigation: z.object({
    id: z.string(),
    url: z.string(),
    title: z.string(),
    status: z.string(),
    workflowStatus: z.string().optional(),
    summary: z.string().optional(),
    trigger: InvestigationTriggerSchema.optional(),
    summaryDescription: z.string().optional(),
    source: z.object({ prompt: z.string() }).optional(),
    workflowReport: z.object({ status: z.string() }).optional(),
    blocks: z
      .array(blockOutputSchema)
      .describe(`First ${MAX_INVESTIGATION_BLOCKS} blocks in notebook order.`),
  }),
});

function clip(value: string | null | undefined) {
  if (!value) return undefined;
  if (value.length <= MAX_FIELD_CHARS) return value;
  return `${value.slice(0, MAX_FIELD_CHARS)}… [${value.length - MAX_FIELD_CHARS} characters omitted]`;
}

function mapBlock(
  block: InvestigationBlock,
): z.infer<typeof blockOutputSchema> {
  const markdown = clip(block.output?.markdown);
  const tableMarkdown = clip(block.output?.tableMarkdown);
  return {
    kind: block.kind,
    title: block.title || undefined,
    content: clip(block.content),
    generationPrompt: clip(block.generationPrompt),
    staleAt: block.staleAt ?? undefined,
    output: markdown || tableMarkdown ? { markdown, tableMarkdown } : undefined,
    outputStatus: block.outputStatus,
    embed: block.embed && { name: block.embed.name },
    embedSource: clip(block.embedSource),
    embedSummary: clip(block.embedSummary),
  };
}

export default defineTool({
  name: "get_investigation",
  title: "Get Seer Investigation",
  access: ["inspect", "seer"],
  experimental: true,
  requiredScopes: ["org:read"],
  description: `Read a Seer investigation's summary, trigger, and first ${MAX_INVESTIGATION_BLOCKS} blocks, including findings, saved queries, and results.`,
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
    const prompt = clip(investigation.source?.prompt);
    return structuredResult({
      investigation: {
        id: investigation.id,
        url: api.getInvestigationUrl(organizationSlug, investigation.id),
        title: investigation.title,
        status: investigation.status,
        workflowStatus: investigation.workflowStatus ?? undefined,
        summary: clip(investigation.summary),
        trigger: investigation.trigger,
        summaryDescription: clip(investigation.summaryDescription),
        source: prompt ? { prompt } : undefined,
        workflowReport: investigation.workflowReport && {
          status: investigation.workflowReport.status,
        },
        blocks: investigation.blocks
          .slice(0, MAX_INVESTIGATION_BLOCKS)
          .map(mapBlock),
      },
    });
  },
});
