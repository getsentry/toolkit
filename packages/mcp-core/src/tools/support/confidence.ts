/**
 * The sampling fields of one events-timeseries bucket. Sentry returns them
 * for EAP datasets only.
 */
interface SampledBucket {
  confidence?: string | null | undefined;
  sampleRate?: number | null | undefined;
}

/**
 * True when Sentry extrapolated the bucket's value from too few sampled
 * events to be reliable. A null confidence on extrapolated data (a sample
 * rate below 1) means Sentry could not estimate a confidence interval at
 * all, so it counts as low, as in Sentry's own charts. Unsampled data is
 * exact.
 */
export function isLowConfidence(bucket: SampledBucket): boolean {
  return (
    bucket.confidence === "low" ||
    (bucket.confidence === null &&
      bucket.sampleRate != null &&
      bucket.sampleRate < 1)
  );
}
