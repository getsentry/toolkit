import { z } from "zod";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { assertProjectRefWithinConstraint } from "./support/project-constraints";

const MAX_BUNDLES_PER_CALL = 100;

export const deleteSourceMapsOutputSchema = z.object({
  projectSlug: z.string(),
  deletedBundleIds: z.array(z.string()),
  notFoundBundleIds: z.array(z.string()),
});

export default defineTool({
  name: "delete_source_maps",
  title: "Delete Source Maps",
  skills: ["project-management"],
  requiredScopes: ["project:releases"],
  description: [
    "Permanently delete uploaded source maps (artifact bundles) from a Sentry project, several at once. Find bundles with find_source_maps.",
    "A bundle that other projects also use stays for them.",
  ].join("\n"),
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlug,
    bundleIds: z
      .array(z.string().trim().uuid())
      .min(1)
      .max(MAX_BUNDLES_PER_CALL)
      .describe("Bundle IDs from find_source_maps."),
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  outputSchema: deleteSourceMapsOutputSchema,
  async handler(params, context: ServerContext) {
    assertProjectRefWithinConstraint({
      resourceLabel: "Source maps",
      scopedProjectSlug: context.constraints.projectSlug,
      project: { slug: params.projectSlug },
    });
    setTargetTagsAndAttributes(params);
    const api = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });

    const deletedBundleIds: string[] = [];
    const notFoundBundleIds: string[] = [];
    // The endpoint deletes one bundleId per request.
    for (const bundleId of new Set(params.bundleIds)) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so a permission or rate-limit error stops the batch at once
      const deleted = await api.deleteArtifactBundle({
        organizationSlug: params.organizationSlug,
        projectSlug: params.projectSlug,
        bundleId,
      });
      (deleted ? deletedBundleIds : notFoundBundleIds).push(bundleId);
    }

    return structuredResult({
      projectSlug: params.projectSlug,
      deletedBundleIds,
      notFoundBundleIds,
    });
  },
});
