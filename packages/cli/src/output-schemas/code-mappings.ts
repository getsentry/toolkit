/**
 * Output schemas of the `sentry code-mappings` commands.
 */

import { array, description, pipe, number, object, string } from "valibot";

/** `code-mappings upload`. */
export const CodeMappingsUploadOutputSchema = object({
  org: pipe(string(), description("Organization slug")),
  project: pipe(string(), description("Project slug")),
  repository: pipe(string(), description("Repository the mappings point to")),
  defaultBranch: pipe(string(), description("Default branch of the mappings")),
  created: pipe(number(), description("Mappings created")),
  updated: pipe(number(), description("Mappings updated")),
  errors: pipe(number(), description("Mappings that failed")),
  totalMappings: pipe(number(), description("Mappings in the file")),
  errorDetails: pipe(
    array(
      object({ stackRoot: string(), sourceRoot: string(), detail: string() }),
    ),
    description("Each failed mapping: its stackRoot and sourceRoot, and why"),
  ),
});
