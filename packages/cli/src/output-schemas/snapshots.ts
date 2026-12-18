/**
 * Output schemas of the `sentry snapshots` commands.
 */

import {
  array,
  description,
  nullable,
  nullish,
  number,
  object,
  optional,
  picklist,
  pipe,
  string,
} from "valibot";

/** One image `snapshots diff` compared. */
export const SnapshotImageDiffSchema = object({
  name: string(),
  status: picklist([
    "unchanged",
    "changed",
    "layout_changed",
    "added",
    "removed",
    "skipped",
    "error",
  ]),
  diffPercentage: optional(number()),
  diffPixelCount: optional(number()),
  diffMaskPath: optional(string()),
  error: optional(string()),
});

/** `snapshots diff`. */
export const SnapshotsDiffOutputSchema = object({
  baseDir: pipe(string(), description("Directory of the baseline images")),
  headDir: pipe(string(), description("Directory of the head images")),
  outputDir: pipe(string(), description("Directory the diff masks go to")),
  threshold: pipe(
    number(),
    description("Pixel color difference threshold, 0.0 to 1.0"),
  ),
  summary: pipe(
    object({
      total: number(),
      changed: number(),
      unchanged: number(),
      added: number(),
      removed: number(),
      skipped: number(),
      errored: number(),
    }),
    description("Image counts: total and by status"),
  ),
  images: pipe(
    array(SnapshotImageDiffSchema),
    description(
      "Each image: its name and status, and for a changed one the share and count of pixels that differ and its diff mask",
    ),
  ),
});

/** `snapshots download`. */
export const SnapshotsDownloadOutputSchema = object({
  org: pipe(string(), description("Organization slug")),
  snapshotId: pipe(string(), description("ID of the snapshot downloaded")),
  output: pipe(string(), description("Directory the images went to")),
  imageCount: pipe(number(), description("Images extracted")),
});

/** `snapshots upload`. */
export const SnapshotsUploadOutputSchema = object({
  imagesFound: pipe(number(), description("Image files found")),
  uploaded: pipe(number(), description("Images uploaded")),
  skipped: pipe(number(), description("Images already uploaded before")),
  snapshot: pipe(
    nullable(
      object({
        artifactId: string(),
        imageCount: number(),
        snapshotUrl: nullish(string()),
      }),
    ),
    description(
      "The snapshot created, with its artifactId, imageCount and snapshotUrl; null when there was nothing to record",
    ),
  ),
});
