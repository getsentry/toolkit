import { z } from "zod";
import {
  type InvestigationSummary,
  InvestigationTriggerSchema,
} from "../../api-client/investigations";

const MAX_FIELD_CHARS = 4000;

export function clip(value: string | null | undefined) {
  if (!value) return undefined;
  if (value.length <= MAX_FIELD_CHARS) return value;
  return `${value.slice(0, MAX_FIELD_CHARS)}… [${value.length - MAX_FIELD_CHARS} characters omitted]`;
}

export const investigationSummaryOutputSchema = z.object({
  investigationId: z.string(),
  url: z.string(),
  title: z.string(),
  archived: z.boolean(),
  runStatus: z.string().optional(),
  summary: z.string().optional(),
  trigger: InvestigationTriggerSchema.optional(),
});

export function mapInvestigationSummary(
  investigation: InvestigationSummary,
  url: string,
  fallbackRunStatus?: string,
): z.infer<typeof investigationSummaryOutputSchema> {
  return {
    investigationId: investigation.id,
    url,
    title: investigation.title,
    archived: investigation.status === "archived",
    runStatus: investigation.workflowStatus ?? fallbackRunStatus,
    summary: clip(investigation.summary),
    trigger: investigation.trigger,
  };
}
