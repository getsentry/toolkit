/**
 * Ingestion delay and incomplete buckets in structured time series results. Imports only zod, so the
 * chart view can share it.
 */
import { z } from "zod";
import type { IngestionMeta } from "../../api-client/schema";

export const ingestionSchema = z
  .object({
    status: z.string(),
    delaySeconds: z.number().nullable(),
    completeThrough: z.string().nullable(),
  })
  .nullable();

export function toStructuredIngestion(
  ingestion: IngestionMeta | undefined,
): z.output<typeof ingestionSchema> {
  return ingestion
    ? {
        status: ingestion.status,
        delaySeconds: ingestion.delaySeconds ?? null,
        completeThrough:
          ingestion.completeThrough === undefined
            ? null
            : new Date(ingestion.completeThrough).toISOString(),
      }
    : null;
}

/** Says how many buckets hold partial data, and whether ingestion is stalled. */
export function incompleteNotes(
  incompleteCount: number,
  bucketCount: number,
  ingestion: z.output<typeof ingestionSchema>,
): string[] {
  if (incompleteCount === 0) return [];
  const through = ingestion?.completeThrough;
  const stalled =
    ingestion?.status === "stalled"
      ? `Sentry ingestion is stalled${through ? `, and data is complete only through ${through}` : ""}. `
      : "";
  return [
    `${stalled}${incompleteCount} of ${bucketCount} buckets are incomplete (see \`incomplete\`). They hold partial data, so a low or zero value in them may not be a real drop.`,
  ];
}
