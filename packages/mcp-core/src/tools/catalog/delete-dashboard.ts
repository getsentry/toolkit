import { z } from "zod";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import {
  assertDashboardWithinProjectConstraint,
  resolveDashboardProjectConstraint,
} from "../support/dashboards";
import {
  assertEditableDashboard,
  withDashboardWriteErrors,
} from "../support/dashboards/widgets";

export default defineTool({
  name: "delete_dashboard",
  title: "Delete Dashboard",
  access: ["project-management"],
  requiredScopes: ["org:read"],
  description: [
    "Permanently delete a Sentry dashboard and all of its widgets. It cannot be restored.",
    "To remove only some widgets, use update_dashboard.",
  ].join("\n"),
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    dashboardId: z
      .string()
      .regex(/^\d+$/)
      .describe("Numeric dashboard ID from find_dashboards."),
  },
  undo: { irreversible: "Sentry deletes the dashboard." },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  outputSchema: z.object({
    success: z.literal(true),
    dashboardId: z.string(),
    title: z.string(),
  }),
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const { organizationSlug, dashboardId } = params;
    setTargetTagsAndAttributes({ organizationSlug });

    const scopedProject = await resolveDashboardProjectConstraint({
      apiService,
      organizationSlug,
      scopedProjectSlug: context.constraints.projectSlug,
    });
    const dashboard = await apiService.getDashboard({
      organizationSlug,
      dashboardId,
    });
    assertDashboardWithinProjectConstraint({
      dashboard,
      scopedProjectSlug: context.constraints.projectSlug,
      projectId: scopedProject?.id,
    });
    assertEditableDashboard(dashboard);

    await withDashboardWriteErrors(() =>
      apiService.deleteDashboard({ organizationSlug, dashboardId }),
    );
    return structuredResult({
      success: true as const,
      dashboardId,
      title: dashboard.title,
    });
  },
});
