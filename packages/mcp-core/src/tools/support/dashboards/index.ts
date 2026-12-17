import { API_MAX_PER_PAGE } from "@sentry/api/client";
import { listSavedAggregateTransformations } from "@sentry/toolkit-core/dashboard-transformations";
import {
  dashboardDroppedEventsDatasets,
  summarizeDroppedEvents,
} from "@sentry/toolkit-core/dropped-events";
import { z } from "zod";
import type {
  Dashboard,
  DashboardListItem,
  Project,
  DashboardWidget,
  SentryApiService,
} from "../../../api-client";
import { fetchEveryPage } from "../../../api-client/pagination";
import { UserInputError } from "../../../errors";
import { logWarn } from "../../../telem/logging";
import { DROPPED_EVENTS_DATASETS } from "../../../utils/events-datasets";
import { isNumericId } from "../../../utils/slug-validation";
import { isPlainObject } from "../../../internal/type-guards";
import {
  formatActor,
  formatDate,
  formatId,
  readString,
} from "../../catalog/support/api-formatting";

function dashboardIncludesProject(
  dashboard: Pick<DashboardListItem, "projects">,
  projectId: string | number | null,
): boolean {
  if (!projectId || dashboard.projects.length === 0) {
    return true;
  }

  return dashboard.projects.some((dashboardProjectId) =>
    Object.is(String(dashboardProjectId), String(projectId)),
  );
}

function dashboardProjectConstraintError(
  resourceLabel: string,
  scopedProjectSlug: string,
) {
  return new UserInputError(
    `${resourceLabel} is outside the active project constraint. Expected project "${scopedProjectSlug}".`,
  );
}

/** Resolves an active project slug constraint to its numeric project ID. */
export async function resolveDashboardProjectConstraint({
  apiService,
  organizationSlug,
  scopedProjectSlug,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  scopedProjectSlug?: string | null | undefined;
}): Promise<Project | null> {
  if (!scopedProjectSlug) {
    return null;
  }

  return await apiService.getProject({
    organizationSlug,
    projectSlugOrId: scopedProjectSlug,
  });
}

/** Filters dashboard list items to those compatible with the active project. */
export function filterDashboardsByProjectConstraint({
  dashboards,
  projectId,
}: {
  dashboards: DashboardListItem[];
  projectId?: string | number | null | undefined;
}): DashboardListItem[] {
  return dashboards.filter((dashboard) =>
    dashboardIncludesProject(dashboard, projectId ?? null),
  );
}

/** Throws when a dashboard with explicit projects excludes the active project. */
export function assertDashboardWithinProjectConstraint({
  dashboard,
  scopedProjectSlug,
  projectId,
}: {
  dashboard: Dashboard;
  scopedProjectSlug?: string | null | undefined;
  projectId?: string | number | null | undefined;
}): void {
  if (
    scopedProjectSlug &&
    !dashboardIncludesProject(dashboard, projectId ?? null)
  ) {
    throw dashboardProjectConstraintError("Dashboard", scopedProjectSlug);
  }
}

const nullableString = z.string().nullable();

const dashboardWidgetSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: nullableString,
  displayType: nullableString,
  widgetType: nullableString,
  datasetSource: nullableString,
  interval: nullableString,
  limit: z.number().nullable(),
  layout: z
    .object({
      x: z.number().nullable(),
      y: z.number().nullable(),
      w: z.number().nullable(),
      h: z.number().nullable(),
    })
    .nullable(),
  queries: z.array(
    z.object({
      name: nullableString,
      conditions: nullableString,
      fields: z.array(z.string()),
      aggregates: z.array(z.string()),
      columns: z.array(z.string()),
      orderby: nullableString,
      transformations: z
        .array(
          z.object({
            aggregateIndex: z
              .number()
              .int()
              .describe("Zero-based position in `aggregates`."),
            aggregate: nullableString.describe(
              "Aggregate at that position; null when the query has none there.",
            ),
            transformations: z
              .array(z.string())
              .describe("Saved transformations in application order."),
            description: z.string(),
          }),
        )
        .nullable()
        .optional()
        .describe(
          "Saved ordered transformations per aggregate position. Duplicate aggregates are separate entries. Omitted when none are saved; null when this Sentry server does not report transformations.",
        ),
    }),
  ),
});

/** Saved dashboard configuration; widgets carry query definitions, not live data. */
export const dashboardDetailsSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  dateCreated: nullableString,
  createdBy: nullableString,
  createdByEmail: nullableString,
  projects: z.array(z.string()),
  environments: z.array(z.string()),
  period: nullableString,
  start: nullableString,
  end: nullableString,
  utc: z.boolean().nullable(),
  expired: z.boolean().nullable(),
  prebuiltId: nullableString,
  isFavorited: z.boolean(),
  filters: z.object({
    releases: z.array(z.string()),
    releaseIds: z.array(z.string()),
    globalFilters: z.array(
      z.object({
        dataset: nullableString,
        tagKey: nullableString,
        value: nullableString,
      }),
    ),
  }),
  widgets: z.array(dashboardWidgetSchema),
});

export type DashboardDetails = z.infer<typeof dashboardDetailsSchema>;

function readNumber(
  value: Record<string, unknown> | null | undefined,
  key: string,
): number | null {
  const field = value?.[key];
  return typeof field === "number" ? field : null;
}

function formatCreator(createdBy: unknown): string | null {
  const name = createdBy ? formatActor(createdBy) : null;
  return name === "unknown" ? null : name;
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function withTransformations(
  query: DashboardWidget["queries"][number],
): Pick<
  DashboardDetails["widgets"][number]["queries"][number],
  "transformations"
> {
  const transformations = listSavedAggregateTransformations(
    query.aggregates,
    query.transformations,
  );
  return transformations === undefined ? {} : { transformations };
}

function toWidget(
  widget: DashboardWidget,
): DashboardDetails["widgets"][number] {
  const layout = widget.layout;
  return {
    id: formatId(widget.id),
    title: widget.title,
    description: widget.description || null,
    displayType: widget.displayType || null,
    widgetType: widget.widgetType || null,
    datasetSource: widget.datasetSource || null,
    interval: widget.interval || null,
    limit: widget.limit ?? null,
    layout: layout
      ? {
          x: readNumber(layout, "x"),
          y: readNumber(layout, "y"),
          w: readNumber(layout, "w"),
          h: readNumber(layout, "h"),
        }
      : null,
    queries: widget.queries.map((query) => ({
      name: query.name || null,
      conditions: query.conditions || null,
      fields: query.fields,
      aggregates: query.aggregates,
      columns: query.columns,
      orderby: query.orderby || null,
      ...withTransformations(query),
    })),
  };
}

function toFilters(
  filters: Record<string, unknown>,
): DashboardDetails["filters"] {
  const globalFilters = Array.isArray(filters["globalFilter"])
    ? filters["globalFilter"].filter(isPlainObject).map((filter) => ({
        dataset: readString(filter, "dataset"),
        tagKey: isPlainObject(filter["tag"])
          ? readString(filter["tag"], "key")
          : null,
        value: readString(filter, "value"),
      }))
    : [];
  return {
    releases: readStringArray(filters["release"]),
    releaseIds: readStringArray(filters["releaseId"]),
    globalFilters,
  };
}

/** Maps saved dashboard metadata, filters, widgets, and query definitions. */
export function toDashboardDetails({
  dashboard,
  dashboardUrl,
}: {
  dashboard: Dashboard;
  dashboardUrl: string;
}): DashboardDetails {
  return {
    id: formatId(dashboard.id),
    title: dashboard.title,
    url: dashboardUrl,
    dateCreated: formatDate(dashboard.dateCreated),
    createdBy: formatCreator(dashboard.createdBy),
    createdByEmail: isPlainObject(dashboard.createdBy)
      ? readString(dashboard.createdBy, "email")
      : null,
    projects: dashboard.projects.map(String),
    environments: dashboard.environment,
    period: dashboard.period || null,
    start: formatDate(dashboard.start),
    end: formatDate(dashboard.end),
    utc:
      dashboard.utc === null || dashboard.utc === undefined
        ? null
        : dashboard.utc === true || dashboard.utc === "true",
    expired: dashboard.expired ?? null,
    prebuiltId:
      dashboard.prebuiltId === null || dashboard.prebuiltId === undefined
        ? null
        : String(dashboard.prebuiltId),
    isFavorited: dashboard.isFavorited ?? false,
    filters: toFilters(dashboard.filters),
    widgets: dashboard.widgets.map(toWidget),
  };
}

/** Maps a dashboard to its details, with a link that opens it in the right project and period. */
export function toDashboardDetailsWithUrl({
  apiService,
  organizationSlug,
  dashboard,
  scopedProject,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  dashboard: Dashboard;
  scopedProject: Project | null;
}): DashboardDetails {
  return toDashboardDetails({
    dashboard,
    dashboardUrl: apiService.getDashboardUrl(
      organizationSlug,
      String(dashboard.id),
      {
        projectId:
          scopedProject?.id ??
          (dashboard.projects.length === 1 ? dashboard.projects[0] : null),
        statsPeriod: dashboard.period ?? null,
      },
    ),
  });
}

function formatCandidates(candidates: DashboardListItem[]): string {
  return candidates
    .slice(0, 5)
    .map((dashboard) => `- ${dashboard.title} (ID: ${formatId(dashboard.id)})`)
    .join("\n");
}

/** Resolves a numeric dashboard ID directly or a single exact title match. */
export async function resolveDashboardId({
  apiService,
  organizationSlug,
  dashboardIdOrTitle,
  projectId,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  dashboardIdOrTitle: string;
  projectId?: string | number | null | undefined;
}): Promise<string> {
  const ref = dashboardIdOrTitle.trim();
  if (isNumericId(ref)) {
    return ref;
  }

  const visibleDashboards = filterDashboardsByProjectConstraint({
    dashboards: await fetchEveryPage(async (cursor) => {
      const page = await apiService.listDashboards({
        organizationSlug,
        query: ref,
        sortBy: "title",
        limit: API_MAX_PER_PAGE,
        cursor,
      });
      return { data: page.dashboards, nextCursor: page.nextCursor };
    }, "resolving the dashboard title"),
    projectId,
  });
  const exactMatches = visibleDashboards.filter(
    (dashboard) => dashboard.title.toLowerCase() === ref.toLowerCase(),
  );

  const [exactMatch] = exactMatches;
  if (exactMatches.length === 1 && exactMatch) {
    return String(exactMatch.id);
  }

  if (exactMatches.length > 1) {
    throw new UserInputError(
      `Multiple dashboards match the title "${ref}". Use a dashboard ID instead.\n\n${formatCandidates(exactMatches)}`,
    );
  }

  const candidateText = visibleDashboards.length
    ? `\n\nDid you mean:\n${formatCandidates(visibleDashboards)}`
    : "";
  throw new UserInputError(
    `No dashboard with title "${ref}" found in "${organizationSlug}".${candidateText}`,
  );
}

export const dashboardDroppedDataSchema = z.object({
  dataset: z.enum(DROPPED_EVENTS_DATASETS),
  totalDropped: z
    .number()
    .describe("Events Sentry dropped unintentionally over the period."),
  share: z
    .number()
    .describe("Dropped share of accepted plus dropped events, from 0 to 1."),
  dominantReasons: z
    .array(z.string())
    .describe("Up to three drop reasons, highest volume first."),
});

export type DashboardDroppedData = z.infer<typeof dashboardDroppedDataSchema>;

/**
 * Material unintentional drops behind a dashboard's time-series widgets, one
 * entry per dataset over the dashboard's projects, environments, and period.
 * Datasets whose request fails are left out.
 */
export async function fetchDashboardDroppedData({
  apiService,
  organizationSlug,
  dashboard,
  projectIds,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  dashboard: Dashboard;
  projectIds: string[];
}): Promise<DashboardDroppedData[]> {
  const timeParams =
    dashboard.start && dashboard.end
      ? { start: dashboard.start, end: dashboard.end }
      : { statsPeriod: dashboard.period || "24h" };
  const results = await Promise.all(
    dashboardDroppedEventsDatasets(dashboard.widgets).map(
      async (dataset): Promise<DashboardDroppedData | null> => {
        try {
          const response = await apiService.getDroppedEvents({
            organizationSlug,
            dataset,
            projectId: projectIds,
            environment: dashboard.environment,
            ...timeParams,
          });
          const summary = summarizeDroppedEvents(response);
          return summary
            ? {
                dataset: dataset === "tracemetrics" ? "metrics" : dataset,
                ...summary,
              }
            : null;
        } catch (error) {
          logWarn(error, {
            loggerScope: ["tools", "get-dashboard-details", "dropped-data"],
            extra: { dataset },
          });
          return null;
        }
      },
    ),
  );
  return results.filter((result) => result !== null);
}
