/**
 * Ingestion delay and incomplete buckets in structured time series results.
 * Imports only zod, so the chart view can share it.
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

/**
 * True for a bucket that holds partial data. A bucket before retention is
 * incomplete too, but it has no data to be partial, so it does not count.
 */
export function isPartialBucket(bucket: {
  incomplete: boolean;
  incompleteReason?: string | undefined;
}): boolean {
  return bucket.incomplete && bucket.incompleteReason !== "OUTSIDE_RETENTION";
}

/**
 * Says how many buckets hold partial data, and whether ingestion is stalled.
 * `see` names the result field that marks those buckets.
 */
export function incompleteNotes(
  partialCount: number,
  bucketCount: number,
  ingestion: z.output<typeof ingestionSchema>,
  see: string,
): string[] {
  if (partialCount === 0) return [];
  const through = ingestion?.completeThrough;
  const stalled =
    ingestion?.status === "stalled"
      ? `Sentry ingestion is stalled${through ? `, and data is complete only through ${through}` : ""}. `
      : "";
  return [
    `${stalled}${partialCount} of ${bucketCount} buckets are incomplete (see ${see}). They hold partial data, so a low or zero value in them may not be a real drop.`,
  ];
}
