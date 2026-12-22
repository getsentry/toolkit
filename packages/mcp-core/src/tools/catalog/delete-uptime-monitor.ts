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

export const deleteUptimeMonitorOutputSchema = z.object({
  success: z.literal(true),
  uptimeMonitorId: z.string(),
  projectSlug: z.string(),
});

export default defineTool({
  name: "delete_uptime_monitor",
  title: "Delete Uptime Monitor",
  access: ["project-management"],
  requiredScopes: ["project:write"],
  description: [
    "Permanently delete a Sentry uptime (HTTP URL check) monitor. To pause it, use update_uptime_monitor.",
    "Scheduled jobs (cron): find_monitors. Metric thresholds: find_metric_monitors.",
  ].join("\n"),
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlug,
    uptimeMonitorId: z
      .string()
      .trim()
      .min(1)
      .describe("Uptime monitor ID from find_uptime_monitors."),
  },
  undo: { irreversible: "Sentry deletes the uptime monitor." },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  outputSchema: deleteUptimeMonitorOutputSchema,
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const organizationSlug = params.organizationSlug;
    setTargetTagsAndAttributes(params);

    assertProjectRefWithinConstraint({
      resourceLabel: "Uptime monitor",
      scopedProjectSlug: context.constraints.projectSlug,
      project: { slug: params.projectSlug },
    });

    await apiService.deleteUptimeMonitor({
      organizationSlug,
      projectSlug: params.projectSlug,
      uptimeMonitorId: params.uptimeMonitorId,
    });

    return structuredResult({
      success: true as const,
      uptimeMonitorId: params.uptimeMonitorId,
      projectSlug: params.projectSlug,
    });
  },
});
