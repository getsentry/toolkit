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

const RESULT_LIMIT = 25;
// Sentry's MetricsArtifactType value for the app itself.
const MAIN_ARTIFACT = 0;
// Sentry's SizeAnalysisState names, indexed by value.
const SIZE_STATES = ["PENDING", "PROCESSING", "COMPLETED", "FAILED", "NOT_RAN"];

export const findMobileBuildsOutputSchema = z.object({
  builds: z.array(
    z.object({
      buildId: z.string(),
      project: z.string(),
      appId: z.string().nullable(),
      version: z.string().nullable(),
      buildConfiguration: z.string().nullable(),
      dateAdded: z.string().nullable(),
      sizeState: z.string().nullable(),
      downloadSizeBytes: z.number().nullable(),
      installSizeBytes: z.number().nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

export default defineTool({
  name: "find_mobile_builds",
  title: "Find Mobile Builds",
  access: ["inspect"],
  requiredScopes: ["org:read"],
  description: `List or search mobile app builds, newest first, with each build's version and its download and install size once analyzed. Returns up to ${RESULT_LIMIT} builds per page.`,
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlug.nullable().default(null),
    query: z
      .string()
      .trim()
      .describe(
        "Builds search query, such as `app_id:com.example.app build_configuration_name:Release build_version:1.2.0`.",
      )
      .nullable()
      .default(null),
    cursor: ParamCursor.nullable().default(null),
  },
  outputSchema: findMobileBuildsOutputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    const { organizationSlug } = params;
    setTargetTagsAndAttributes({ organizationSlug });

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const { builds, nextCursor } = await apiService.listMobileBuildsPage({
      organizationSlug,
      projectSlug: params.projectSlug ?? undefined,
      query: params.query ?? undefined,
      cursor: params.cursor ?? undefined,
      limit: RESULT_LIMIT,
    });

    return structuredResult({
      builds: builds.map((build) => {
        const size = build.size_info?.size_metrics?.find(
          (metric) => metric.metrics_artifact_type === MAIN_ARTIFACT,
        );
        return {
          buildId: build.id,
          project: build.project_slug,
          appId: build.app_info.app_id,
          version: build.app_info.version,
          buildConfiguration: build.app_info.build_configuration ?? null,
          dateAdded: build.app_info.date_added ?? null,
          sizeState: build.size_info
            ? (SIZE_STATES[build.size_info.state] ?? null)
            : null,
          downloadSizeBytes: size?.download_size_bytes ?? null,
          installSizeBytes: size?.install_size_bytes ?? null,
        };
      }),
      nextCursor,
    });
  },
});
