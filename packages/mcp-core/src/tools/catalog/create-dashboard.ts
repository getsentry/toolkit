import { setAttributes, setTags } from "@sentry/core";
import { z } from "zod";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamPeriod,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import {
  dashboardDetailsSchema,
  resolveDashboardProjectConstraint,
  toDashboardDetailsWithUrl,
} from "../support/dashboards";
import {
  assignWidgetLayouts,
  buildNewWidget,
  DASHBOARD_API_DOC_PATHS,
  formatDashboardDocInstruction,
  MAX_DASHBOARD_WIDGETS,
  ParamNewDashboardWidget,
  withDashboardWriteErrors,
} from "../support/dashboards/widgets";
import { assertProjectRefWithinConstraint } from "./support/project-constraints";

export const createDashboardOutputSchema = z.object({
  dashboard: dashboardDetailsSchema,
});

export default defineTool({
  name: "create_dashboard",
  title: "Create Dashboard",
  access: ["project-management"],
  requiredScopes: ["org:read"],
  description: (context) =>
    [
      "Create a Sentry dashboard with chart, table, big number, and text widgets over errors, spans, logs, metrics, or issues. Returns the saved dashboard with its URL and widget IDs.",
      formatDashboardDocInstruction(DASHBOARD_API_DOC_PATHS.create, context),
      "To change an existing dashboard, use update_dashboard.",
      "After a timeout or error, check find_dashboards before retrying: it may already exist.",
    ]
      .filter(Boolean)
      .join("\n"),
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    title: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .describe(
        "Dashboard title. Sentry appends a number when the title is taken.",
      ),
    intent: z
      .enum(["ephemeral", "permanent"])
      .describe(
        "`ephemeral` for a throwaway dashboard that answers a one-off question or investigation. `permanent` for one the user will keep and come back to, such as for ongoing monitoring.",
      ),
    widgets: z
      .array(ParamNewDashboardWidget)
      .max(MAX_DASHBOARD_WIDGETS)
      .default([]),
    projectSlugs: z
      .array(ParamProjectSlug)
      .min(1)
      .optional()
      .describe(
        "Projects the dashboard shows. Omit for the user's projects. Scope projects here, not with project: filters in widget queries.",
      ),
    environments: z.array(z.string().trim().min(1)).min(1).optional(),
    period: ParamPeriod.optional().describe(
      "Default time range, such as `24h` or `14d`.",
    ),
  },
  undo: { tool: "delete_dashboard" },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  outputSchema: createDashboardOutputSchema,
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const organizationSlug = params.organizationSlug;
    setTargetTagsAndAttributes({ organizationSlug });
    // Recorded so we can tell throwaway dashboards from ones meant to be kept.
    const intentContext = { "dashboard.intent": params.intent };
    setTags(intentContext);
    setAttributes(intentContext);

    for (const projectSlug of params.projectSlugs ?? []) {
      assertProjectRefWithinConstraint({
        resourceLabel: "Dashboard",
        scopedProjectSlug: context.constraints.projectSlug,
        project: { slug: projectSlug },
      });
    }
    // Build widgets first so invalid input fails before any request.
    const widgets = assignWidgetLayouts([], params.widgets.map(buildNewWidget));

    const scopedProject = await resolveDashboardProjectConstraint({
      apiService,
      organizationSlug,
      scopedProjectSlug: context.constraints.projectSlug,
    });
    const projects = scopedProject
      ? [Number(scopedProject.id)]
      : params.projectSlugs
        ? await Promise.all(
            params.projectSlugs.map(async (projectSlug) => {
              const project = await apiService.getProject({
                organizationSlug,
                projectSlugOrId: projectSlug,
              });
              return Number(project.id);
            }),
          )
        : undefined;

    const dashboard = await withDashboardWriteErrors(
      () =>
        apiService.createDashboard({
          organizationSlug,
          body: {
            title: params.title,
            widgets,
            ...(projects === undefined ? {} : { projects }),
            ...(params.environments === undefined
              ? {}
              : { environment: params.environments }),
            ...(params.period === undefined ? {} : { period: params.period }),
          },
        }),
      params.widgets.map((widget) => widget.title),
      { creating: true },
    );

    return structuredResult({
      dashboard: toDashboardDetailsWithUrl({
        apiService,
        organizationSlug,
        dashboard,
        scopedProject,
      }),
    });
  },
});
