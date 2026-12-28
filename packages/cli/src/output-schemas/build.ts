/**
 * Output schemas of the `sentry build` commands.
 */

import {
  array,
  description,
  nullable,
  number,
  object,
  picklist,
  pipe,
  string,
} from "valibot";

/** `build download`. */
export const BuildDownloadOutputSchema = object({
  buildId: pipe(string(), description("ID of the build downloaded")),
  org: pipe(string(), description("Organization slug")),
  output: pipe(string(), description("Path the artifact was written to")),
  format: pipe(
    picklist(["ipa", "apk"]),
    description("Artifact format: ipa or apk"),
  ),
});

/** `build upload`. */
export const BuildUploadOutputSchema = object({
  builds: pipe(
    array(
      object({
        path: string(),
        artifactUrl: nullable(string()),
        error: nullable(string()),
      }),
    ),
    description(
      "Each build file: its path, and the artifact URL, or null and the error when it failed",
    ),
  ),
  uploadedCount: pipe(number(), description("Builds uploaded")),
});
