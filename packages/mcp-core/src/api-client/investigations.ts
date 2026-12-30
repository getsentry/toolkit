import { z } from "zod";

// Select only the trigger details safe to return. A user trigger also contains a profile.
export const InvestigationTriggerSchema = z.object({
  type: z.string().nullish(),
  runId: z.string().nullish(),
  automation: z
    .object({
      id: z.string().nullish(),
      name: z.string().nullish(),
    })
    .nullish(),
  detector: z
    .object({
      id: z.string().nullish(),
      name: z.string().nullish(),
      type: z.string().nullish(),
    })
    .nullish(),
});

const investigationBlockSchema = z.object({
  kind: z.string().nullish(),
  title: z.string().nullish(),
  content: z.string().nullish(),
  generationPrompt: z.string().nullish(),
  staleAt: z.string().nullish(),
  embedSource: z.string().nullish(),
  embedSummary: z.string().nullish(),
  outputStatus: z.string().nullish(),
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
  title: z.string().nullish(),
  status: z.string().nullish(),
  summary: z.string().nullish(),
  trigger: InvestigationTriggerSchema.nullish().catch(undefined),
  workflowStatus: z.string().nullish(),
});

export type InvestigationSummary = z.infer<typeof investigationSummarySchema>;

export const InvestigationListSchema = z.array(
  investigationSummarySchema.extend({ dateUpdated: z.string().nullish() }),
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
