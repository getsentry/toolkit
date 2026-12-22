import { z } from "zod";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

const CHANGE_LIMIT = 20;

export const getSizeAnalysisOutputSchema = z.object({
  buildId: z.string(),
  appId: z.string().nullable(),
  version: z.string().nullable(),
  state: z.string(),
  errorMessage: z.string().nullable(),
  downloadSizeBytes: z.number().nullable(),
  installSizeBytes: z.number().nullable(),
  components: z.array(
    z.object({
      type: z.string(),
      name: z.string(),
      downloadSizeBytes: z.number(),
      installSizeBytes: z.number(),
    }),
  ),
  insights: z.array(
    z.object({ type: z.string(), potentialSavingsBytes: z.number() }),
  ),
  baseBuildId: z.string().nullable(),
  comparisons: z.array(
    z.object({
      type: z.string(),
      name: z.string().nullable(),
      state: z.string(),
      downloadDiffBytes: z.number().nullable(),
      installDiffBytes: z.number().nullable(),
      totalChanges: z.number().nullable(),
      largestChanges: z.array(
        z.object({
          path: z.string(),
          change: z.string(),
          sizeDiffBytes: z.number(),
        }),
      ),
    }),
  ),
});

export default defineTool({
  name: "get_size_analysis",
  title: "Get Size Analysis",
  access: ["inspect"],
  requiredScopes: ["org:read"],
  description: `Get a mobile app build's size analysis: download and install size, size per component, and potential savings. If Sentry has already compared the build with a base build, also returns the size difference and the ${CHANGE_LIMIT} largest file changes. To find a build ID by app or version, use find_mobile_builds.`,
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    buildId: z.string().trim().min(1).describe("Numeric mobile build ID."),
    baseBuildId: z
      .string()
      .trim()
      .min(1)
      .describe(
        "Build to compare with, if Sentry has already compared the two. Omit for the build's own base.",
      )
      .nullable()
      .default(null),
    regionUrl: ParamRegionUrl.nullable().default(null),
  },
  outputSchema: getSizeAnalysisOutputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    setTargetTagsAndAttributes(params);

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const analysis = await apiService.getSizeAnalysis({
      organizationSlug: params.organizationSlug,
      buildId: params.buildId,
      baseBuildId: params.baseBuildId ?? undefined,
    });

    return structuredResult({
      buildId: analysis.buildId,
      appId: analysis.appInfo.appId,
      version: analysis.appInfo.version,
      state: analysis.state,
      errorMessage: analysis.errorMessage,
      downloadSizeBytes: analysis.downloadSize,
      installSizeBytes: analysis.installSize,
      components: (analysis.appComponents ?? []).map((component) => ({
        type: component.componentType,
        name: component.name,
        downloadSizeBytes: component.downloadSize,
        installSizeBytes: component.installSize,
      })),
      insights: Object.entries(analysis.insights ?? {}).flatMap(
        ([type, insight]) =>
          insight && typeof insight === "object"
            ? [{ type, potentialSavingsBytes: insight.totalSavings }]
            : [],
      ),
      baseBuildId: analysis.baseBuildId,
      comparisons: (analysis.comparisons ?? []).map((comparison) => {
        const diff = comparison.sizeMetricDiff;
        // Null until the comparison succeeds.
        const changes = comparison.diffItems;
        return {
          type: comparison.metricsArtifactType,
          name: comparison.identifier,
          state: comparison.state,
          downloadDiffBytes: diff
            ? diff.headDownloadSize - diff.baseDownloadSize
            : null,
          installDiffBytes: diff
            ? diff.headInstallSize - diff.baseInstallSize
            : null,
          totalChanges: changes?.length ?? null,
          largestChanges: [...(changes ?? [])]
            .sort((a, b) => Math.abs(b.sizeDiff) - Math.abs(a.sizeDiff))
            .slice(0, CHANGE_LIMIT)
            .map((change) => ({
              path: change.path,
              change: change.type,
              sizeDiffBytes: change.sizeDiff,
            })),
        };
      }),
    });
  },
});
