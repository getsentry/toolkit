import { z } from "zod";
import type { DashboardWidgetWrite } from "../../api-client";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import { ParamOrganizationSlug, ParamRegionUrl } from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";
import {
  assertDashboardWithinProjectConstraint,
  dashboardDetailsSchema,
  resolveDashboardId,
  resolveDashboardProjectConstraint,
  toDashboardDetailsWithUrl,
} from "../support/dashboards";
import {
  assertEditableDashboard,
  assertWidgetCount,
  assignWidgetLayouts,
  buildNewWidget,
  buildWidgetChange,
  DASHBOARD_API_DOC_PATHS,
  formatDashboardDocInstruction,
  MAX_DASHBOARD_WIDGETS,
  ParamDashboardWidgetChange,
  ParamNewDashboardWidget,
  withDashboardWriteErrors,
} from "../support/dashboards/widgets";

export const updateDashboardOutputSchema = z.object({
  dashboard: dashboardDetailsSchema,
});

export default defineTool({
  name: "update_dashboard",
  title: "Update Dashboard",
  access: ["project-management"],
  requiredScopes: ["org:read"],
  description: (context) =>
    [
      "Edit a Sentry dashboard in one call: rename it, add widgets, change widget queries, display, or layout, and remove widgets. Widgets it does not name stay as they are.",
      "Read it with get_dashboard_details first for widget IDs. Sentry keeps the previous version in the dashboard's revision history.",
      formatDashboardDocInstruction(DASHBOARD_API_DOC_PATHS.update, context),
    ]
      .filter(Boolean)
      .join("\n"),
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    dashboardIdOrTitle: z
      .string()
      .trim()
      .min(1)
      .describe(
        "The dashboard's numeric ID or exact title; a title must match exactly one dashboard, ignoring case.",
      ),
    title: z.string().trim().min(1).max(255).optional(),
    addWidgets: z
      .array(ParamNewDashboardWidget)
      .min(1)
      .max(MAX_DASHBOARD_WIDGETS)
      .optional()
      .describe("Widgets to add, placed after the existing ones by default."),
    updateWidgets: z
      .array(ParamDashboardWidgetChange)
      .min(1)
      .max(MAX_DASHBOARD_WIDGETS)
      .optional(),
    removeWidgetIds: z
      .array(z.string().regex(/^\d+$/))
      .min(1)
      .max(MAX_DASHBOARD_WIDGETS)
      .optional()
      .describe("IDs of widgets to delete, from get_dashboard_details."),
  },
  undo: "self",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    // Added widgets are created again on every call.
    idempotentHint: false,
    openWorldHint: true,
  },
  outputSchema: updateDashboardOutputSchema,
  async handler(params, context: ServerContext) {
    if (
      params.title === undefined &&
      params.addWidgets === undefined &&
      params.updateWidgets === undefined &&
      params.removeWidgetIds === undefined
    ) {
      // oxlint-disable-next-line toolkit/no-handler-input-checks -- the tool resends every widget, so an empty edit saves a no-op revision
      throw new UserInputError(
        "Provide at least one change: a new title, or widgets to add, update, or remove.",
      );
    }
    const changes = params.updateWidgets ?? [];
    const removeIds = new Set(params.removeWidgetIds ?? []);
    const changeIds = changes.map((change) => change.widgetId);
    const repeated = changeIds.find(
      (id, index) => changeIds.indexOf(id) !== index || removeIds.has(id),
    );
    if (repeated) {
      // oxlint-disable-next-line toolkit/no-handler-input-checks -- update and remove merge into one widget list; a repeat would lose a change
      throw new UserInputError(
        `Widget ${repeated} appears more than once across the update and remove lists. Name each widget once.`,
      );
    }
    // Build new widgets first so invalid input fails before any request.
    const newWidgets = (params.addWidgets ?? []).map(buildNewWidget);

    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const organizationSlug = params.organizationSlug;
    setTargetTagsAndAttributes({ organizationSlug });

    const scopedProject = await resolveDashboardProjectConstraint({
      apiService,
      organizationSlug,
      scopedProjectSlug: context.constraints.projectSlug,
    });
    const dashboardId = await resolveDashboardId({
      apiService,
      organizationSlug,
      dashboardIdOrTitle: params.dashboardIdOrTitle,
      projectId: scopedProject?.id,
    });
    const current = await apiService.getDashboard({
      organizationSlug,
      dashboardId,
    });
    assertDashboardWithinProjectConstraint({
      dashboard: current,
      scopedProjectSlug: context.constraints.projectSlug,
      projectId: scopedProject?.id,
    });
    assertEditableDashboard(current);

    const existingById = new Map(
      current.widgets.map((widget) => [String(widget.id), widget]),
    );
    const unknownId = [...changeIds, ...removeIds].find(
      (id) => !existingById.has(id),
    );
    if (unknownId) {
      const known = current.widgets
        .map((widget) => `- ${widget.title} (ID: ${widget.id})`)
        .join("\n");
      throw new UserInputError(
        `Widget ${unknownId} is not on dashboard "${current.title}".${known ? `\n\nIts widgets:\n${known}` : ""}`,
      );
    }

    const changeById = new Map(
      changes.map((change) => [change.widgetId, change]),
    );
    const keptWidgets = current.widgets.filter(
      (widget) => !removeIds.has(String(widget.id)),
    );
    // Sentry deletes widgets left out of the list and keeps every field an
    // existing widget omits, so an unchanged widget is sent as its ID alone.
    const keptPayload: DashboardWidgetWrite[] = keptWidgets.map((widget) => {
      const change = changeById.get(String(widget.id));
      return change
        ? buildWidgetChange(widget, change)
        : { id: String(widget.id) };
    });
    const widgets = [
      ...keptPayload,
      ...assignWidgetLayouts(
        keptWidgets.map(
          (widget, index) => keptPayload[index]?.layout ?? widget.layout,
        ),
        newWidgets,
      ),
    ];
    assertWidgetCount(widgets.length);

    const dashboard = await withDashboardWriteErrors(
      () =>
        apiService.updateDashboard({
          organizationSlug,
          dashboardId,
          body: {
            title: params.title ?? current.title,
            widgets,
            revisionSource: "edit-with-agent",
          },
        }),
      [
        ...keptWidgets.map(
          (widget) => changeById.get(String(widget.id))?.title ?? widget.title,
        ),
        ...newWidgets.map((widget) => widget.title ?? ""),
      ],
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
