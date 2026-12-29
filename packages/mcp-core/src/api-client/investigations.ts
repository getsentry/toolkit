import { z } from "zod";

// Select only the trigger details safe to return. A user trigger also contains a profile.
export const InvestigationTriggerSchema = z.object({
  type: z.string(),
  runId: z.string().optional(),
  automation: z
    .object({
      id: z.string(),
      name: z.string().nullable(),
    })
    .optional(),
  detector: z
    .object({
      id: z.string(),
      name: z.string().nullable(),
      type: z.string().nullable(),
    })
    .optional(),
});

const investigationBlockSchema = z.object({
  kind: z.string(),
  title: z.string(),
  content: z.string(),
  generationPrompt: z.string().nullish(),
  staleAt: z.string().nullish(),
  embedSource: z.string().nullish(),
  embedSummary: z.string().nullish(),
  outputStatus: z.string().optional(),
  output: z
    .object({
      markdown: z.string().nullish(),
      tableMarkdown: z.string().nullish(),
    })
    .optional()
    .catch(undefined),
});

export type InvestigationBlock = z.infer<typeof investigationBlockSchema>;

export const INVESTIGATION_TRIGGER_FILTERS = [
  "me",
  "user",
  "automation",
  "detector",
] as const;
export type InvestigationTriggerFilter =
  (typeof INVESTIGATION_TRIGGER_FILTERS)[number];

const investigationSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  summary: z.string().nullish(),
  trigger: InvestigationTriggerSchema.optional().catch(undefined),
  workflowStatus: z.string().nullish(),
});

export type InvestigationSummary = z.infer<typeof investigationSummarySchema>;

export const InvestigationListSchema = z.array(
  investigationSummarySchema.extend({ dateUpdated: z.string() }),
);

export const InvestigationSchema = investigationSummarySchema
  .extend({
    summaryDescription: z.string().nullish(),
    source: z.object({ prompt: z.string() }).optional().catch(undefined),
    workflowReport: z
      .object({ status: z.string() })
      .optional()
      .catch(undefined),
    blocks: z.array(investigationBlockSchema),
  })
  // Detail reads can return the same workflow status under the report.
  .transform(({ workflowReport, ...investigation }) => ({
    ...investigation,
    workflowStatus: investigation.workflowStatus ?? workflowReport?.status,
  }));
