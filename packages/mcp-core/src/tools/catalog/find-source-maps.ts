import { z } from "zod";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamCursor,
  ParamOrganizationSlug,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import { assertProjectRefWithinConstraint } from "./support/project-constraints";

export const findSourceMapsOutputSchema = z.object({
  bundles: z.array(
    z.object({
      bundleId: z.string(),
      releases: z.array(
        z.object({
          release: z.string().nullable(),
          dist: z.string().nullable(),
        }),
      ),
      fileCount: z.number(),
      dateUploaded: z.string().nullable(),
      dateModified: z.string().nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

export default defineTool({
  name: "find_source_maps",
  title: "Find Source Maps",
  skills: ["inspect"],
  requiredScopes: ["project:read"],
  description:
    "List a project's uploaded source maps (artifact bundles), newest upload first. Returns each bundle ID, its releases and dists, file count, and upload date.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlug,
    query: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Exact release or dist name, or a bundle ID or debug ID. Not a substring match.",
      ),
    cursor: ParamCursor.optional(),
    limit: z.number().int().min(1).max(100).default(25),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: findSourceMapsOutputSchema,
  async handler(params, context: ServerContext) {
    assertProjectRefWithinConstraint({
      resourceLabel: "Source map list",
      scopedProjectSlug: context.constraints.projectSlug,
      project: { slug: params.projectSlug },
    });
    setTargetTagsAndAttributes(params);
    const api = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });

    const page = await api.listArtifactBundlesPage({
      organizationSlug: params.organizationSlug,
      projectSlug: params.projectSlug,
      query: params.query,
      cursor: params.cursor,
      limit: params.limit,
    });

    return structuredResult({
      bundles: page.bundles.map((bundle) => ({
        bundleId: bundle.bundleId,
        releases: bundle.associations,
        fileCount: bundle.fileCount,
        dateUploaded: bundle.date,
        dateModified: bundle.dateModified,
      })),
      nextCursor: page.nextCursor,
    });
  },
});
