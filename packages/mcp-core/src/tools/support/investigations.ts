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
  id: z.string(),
  url: z.string(),
  title: z.string().optional(),
  status: z.string().optional(),
  workflowStatus: z.string().optional(),
  summary: z.string().optional(),
  trigger: InvestigationTriggerSchema.optional(),
});

export function mapInvestigationSummary(
  investigation: InvestigationSummary,
  url: string,
): z.infer<typeof investigationSummaryOutputSchema> {
  return {
    id: investigation.id,
    url,
    title: investigation.title ?? undefined,
    status: investigation.status ?? undefined,
    workflowStatus: investigation.workflowStatus ?? undefined,
    summary: clip(investigation.summary),
    trigger: investigation.trigger ?? undefined,
  };
}
