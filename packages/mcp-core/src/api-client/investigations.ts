import { z } from "zod";

// Select only the trigger details safe to return. A user trigger also contains a profile.
export const InvestigationTriggerSchema = z.object({
  type: z.string(),
  runId: z.string().optional(),
  automation: z
    .object({
      id: z.string(),
      name: z.string().nullable(),
      strategy: z.string().optional(),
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

export const InvestigationSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  summary: z.string().nullish(),
  summaryDescription: z.string().nullish(),
  trigger: InvestigationTriggerSchema.optional().catch(undefined),
  source: z.object({ prompt: z.string() }).optional().catch(undefined),
  workflowStatus: z.string().nullish(),
  // Some detail responses only include run status on the optional report.
  workflowReport: z.object({ status: z.string() }).optional().catch(undefined),
  blocks: z.array(investigationBlockSchema),
});
