import {
  isEquation,
  isTracemetricsAggregate,
  parseFunction,
} from "@sentry/toolkit-core/events-fields";
import { z } from "zod";
import {
  ApiPermissionError,
  ApiValidationError,
  type Dashboard,
  type DashboardWidget,
  type DashboardWidgetQueryWrite,
  type DashboardWidgetWrite,
} from "../../../api-client";
import { UserInputError } from "../../../errors";
import { formatAvailableToolCallInstruction } from "../../../internal/tool-helpers/tool-call-formatting";
import { isPlainObject } from "../../../internal/type-guards";
import type { DescriptionContext } from "../../types";
import { SEARCH_SYNTAX_POINTER } from "../search-events/search-syntax";

// Widget rules mirror getsentry/sentry
// src/sentry/api/serializers/rest_framework/dashboard.py and
// src/sentry/models/dashboard_widget.py. Sentry validates display types per
// dataset, limit maximums, and query syntax itself, with clear messages, so
// those checks are left to it.

/** Sentry's dashboard grid width, in columns. */
const GRID_COLUMNS = 6;

/** `Dashboard.MAX_WIDGETS` in Sentry. */
export const MAX_DASHBOARD_WIDGETS = 30;

/** Sentry's limit for grouped chart widgets: series across all aggregates. */
const MAX_GROUPED_CHART_SERIES = 10;

/** `get_max_widget_limit` in Sentry: the most groups or rows a widget shows. */
function maxLimit(displayType: string): number {
  const max: Record<string, number> = { categorical_bar: 25, table: 20 };
  return max[displayType] ?? 10;
}

const SHORT_DISPLAY_TYPES = new Set(["big_number", "text"]);
const UNGROUPED_LIMIT_DISPLAY_TYPES = new Set(["table", "big_number"]);

const DEFAULT_SIZES: Record<string, { w: number; h: number }> = {
  big_number: { w: 2, h: 1 },
  table: { w: 6, h: 2 },
};
const FALLBACK_SIZE = { w: 3, h: 2 };

/**
 * The API docs page for each dashboard write. Its request body lists every
 * widget and query field with its rules, from the same schema Sentry checks
 * writes against.
 */
export const DASHBOARD_API_DOC_PATHS = {
  create: "/api/dashboards/create-a-new-dashboard-for-an-organization/",
  update: "/api/dashboards/edit-an-organizations-custom-dashboard/",
} as const;

/**
 * Points a dashboard write tool at its API docs page, or null when the
 * session cannot call get_doc.
 */
export function formatDashboardDocInstruction(
  path: string,
  context: DescriptionContext,
): string | null {
  return formatAvailableToolCallInstruction({
    toolName: "get_doc",
    purpose: `with path \`${path}\` for every widget and query field and its rules.`,
    ...context,
  });
}

/** Aggregations each metric type supports, from Sentry's metrics docs. */
const METRIC_TYPE_FUNCTIONS: Record<string, ReadonlySet<string>> = {
  counter: new Set(["sum", "per_second", "per_minute"]),
  gauge: new Set(["avg", "min", "max", "per_second", "per_minute"]),
  distribution: new Set([
    "p50",
    "p75",
    "p90",
    "p95",
    "p99",
    "avg",
    "min",
    "max",
    "sum",
    "count",
    "per_second",
    "per_minute",
  ]),
};

/** The only series issue charts plot, like Sentry's issue timeseries endpoint. */
const ISSUE_CHART_AGGREGATES = new Set([
  "count(new_issues)",
  "count(resolved_issues)",
]);
const ISSUE_CHART_DISPLAY_TYPES = new Set(["line", "area", "bar"]);
const ISSUE_SORTS = new Set(["date", "new", "trends", "freq", "user"]);

const TRACEMETRICS_FORMAT =
  "aggregation(value,metric_name,metric_type,unit), such as p95(value,checkout.duration,distribution,millisecond)";

const ParamWidgetDisplayType = z.enum([
  "line",
  "area",
  "bar",
  "categorical_bar",
  "table",
  "big_number",
  "text",
]);

const ParamWidgetType = z
  .enum(["error-events", "spans", "logs", "tracemetrics", "issue"])
  .describe(
    "Dataset: spans for most widgets, error-events for errors, tracemetrics for metrics from search_metrics, issue for issue lists. Text widgets have none.",
  );

const ParamWidgetLayout = z
  .object({
    x: z
      .number()
      .int()
      .min(0)
      .max(GRID_COLUMNS - 1),
    y: z.number().int().min(0),
    w: z.number().int().min(1).max(GRID_COLUMNS),
    h: z.number().int().min(1),
  })
  .refine((layout) => layout.x + layout.w <= GRID_COLUMNS, {
    message: `x + w must not exceed ${GRID_COLUMNS}.`,
  })
  .describe(
    "Position in the 6-column grid. Omit to place the widget after the existing ones.",
  );

const widgetFields = {
  title: z.string().trim().min(1).max(255),
  description: z
    .string()
    .max(15000)
    .describe(
      "Shown under the title, up to 350 characters. For a text widget, its markdown content.",
    ),
  displayType: ParamWidgetDisplayType,
  widgetType: ParamWidgetType,
  aggregates: z
    .array(z.string().trim().min(1))
    .describe(
      `Aggregates to plot, such as count() or p95(span.duration). A numeric custom attribute in spans or logs is tags[name,number]. tracemetrics uses ${TRACEMETRICS_FORMAT}.`,
    ),
  groupBy: z
    .array(z.string().trim().min(1))
    .describe(
      "Attributes or tags to group by, such as transaction or a custom attribute. An attribute does not need stored data yet.",
    ),
  query: z
    .string()
    .describe(
      `${SEARCH_SYNTAX_POINTER}, such as \`level:error url:*checkout*\`. Look up keys with search_attributes.`,
    ),
  sort: z
    .string()
    .describe(
      "Field or aggregate to sort by, `-` first for descending. With groupBy, defaults to the first aggregate, descending.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .describe(
      "Groups or rows to show. Grouped charts default to the most Sentry allows.",
    ),
  layout: ParamWidgetLayout,
};

/** A widget to add to a dashboard. */
export const ParamNewDashboardWidget = z.object({
  title: widgetFields.title,
  description: widgetFields.description.optional(),
  displayType: widgetFields.displayType,
  widgetType: widgetFields.widgetType.optional(),
  aggregates: widgetFields.aggregates.optional(),
  groupBy: widgetFields.groupBy.optional(),
  query: widgetFields.query.optional(),
  sort: widgetFields.sort.optional(),
  limit: widgetFields.limit.optional(),
  layout: widgetFields.layout.optional(),
});

export type NewDashboardWidget = z.infer<typeof ParamNewDashboardWidget>;

/** Changes to one existing widget; omitted fields stay unchanged. */
export const ParamDashboardWidgetChange =
  ParamNewDashboardWidget.partial().extend({
    widgetId: z
      .string()
      .regex(/^\d+$/)
      .describe("Widget ID from get_dashboard_details."),
  });

export type DashboardWidgetChange = z.infer<typeof ParamDashboardWidgetChange>;

type WidgetLayout = NonNullable<DashboardWidgetWrite["layout"]>;

function minHeight(displayType: string | null | undefined): number {
  return displayType && SHORT_DISPLAY_TYPES.has(displayType) ? 1 : 2;
}

function widgetError(title: string, message: string): UserInputError {
  return new UserInputError(`Widget "${title}": ${message}`);
}

/** The widget fields that decide whether a widget is valid. */
type EffectiveWidget = {
  title: string;
  description?: string | null | undefined;
  displayType: string;
  widgetType?: string | null | undefined;
  aggregates: string[];
  groupBy: string[];
  query?: string | undefined;
  sort?: string | undefined;
  layout?: z.infer<typeof ParamWidgetLayout> | undefined;
};

/**
 * Checks what Sentry would reject with an unclear message, or accept and then
 * fail to render, before anything is written.
 */
function assertValidWidget(widget: EffectiveWidget): void {
  const { title } = widget;
  if (widget.displayType === "text") {
    if (
      widget.widgetType ||
      widget.aggregates.length > 0 ||
      widget.groupBy.length > 0 ||
      widget.query ||
      widget.sort
    ) {
      throw widgetError(
        title,
        "text widgets have only a title and a markdown description, with no widgetType or query fields.",
      );
    }
  } else {
    if (!widget.widgetType) {
      throw widgetError(title, "widgetType is required.");
    }
    if (widget.description && widget.description.length > 350) {
      throw widgetError(title, "description must be at most 350 characters.");
    }
    if (
      widget.aggregates.length === 0 &&
      (widget.widgetType !== "issue" || widget.groupBy.length === 0)
    ) {
      throw widgetError(
        title,
        widget.widgetType === "issue"
          ? "issue widgets need aggregates or groupBy fields, such as issue, title, and assignee."
          : "add at least one aggregate, such as count().",
      );
    }
    if (widget.widgetType === "issue") {
      assertValidIssueWidget(widget);
    }
    if (widget.widgetType === "tracemetrics") {
      const invalid = widget.aggregates.find(
        (aggregate) =>
          !isEquation(aggregate) && !isTracemetricsAggregate(aggregate),
      );
      if (invalid) {
        throw widgetError(
          title,
          `"${invalid}" is not a metric aggregate. tracemetrics aggregates use ${TRACEMETRICS_FORMAT}; search_metrics shows a metric's type and unit.`,
        );
      }
      for (const aggregate of widget.aggregates) {
        const metric = isEquation(aggregate)
          ? null
          : unsupportedMetricFunction(aggregate);
        if (metric) {
          throw widgetError(
            title,
            `"${aggregate}": ${metric.type} metrics support only ${[...metric.functions].join(", ")}.`,
          );
        }
      }
    }
  }
  if (widget.layout && widget.layout.h < minHeight(widget.displayType)) {
    throw widgetError(
      title,
      `layout.h must be at least ${minHeight(widget.displayType)} for ${widget.displayType} widgets.`,
    );
  }
}

/** Issue charts plot only issue counts, and issue widgets sort by name. */
function assertValidIssueWidget(widget: EffectiveWidget): void {
  if (ISSUE_CHART_DISPLAY_TYPES.has(widget.displayType)) {
    const invalid = widget.aggregates.find(
      (aggregate) => !ISSUE_CHART_AGGREGATES.has(aggregate),
    );
    if (invalid) {
      throw widgetError(
        widget.title,
        `issue charts plot only count(new_issues) or count(resolved_issues), not "${invalid}".`,
      );
    }
  }
  if (widget.sort && !ISSUE_SORTS.has(widget.sort)) {
    throw widgetError(
      widget.title,
      "issue widgets sort only by date, new, trends, freq, or user, with no `-`.",
    );
  }
}

/**
 * The metric type and its supported functions when a trace metrics
 * aggregate uses a function its type does not support. An unknown type
 * passes, so Sentry decides.
 */
function unsupportedMetricFunction(
  aggregate: string,
): { type: string; functions: ReadonlySet<string> } | null {
  const parsed = parseFunction(aggregate);
  if (!parsed) {
    return null;
  }
  const offset = parsed.filter === undefined ? 0 : 1;
  const type = parsed.arguments[offset + 2]?.trim() ?? "";
  const functions = METRIC_TYPE_FUNCTIONS[type];
  return functions && !functions.has(parsed.name.replace(/_if$/, ""))
    ? { type, functions }
    : null;
}

/**
 * Sentry requires a limit on grouped charts, at most 10 series across the
 * aggregates. Use the most it allows so no group is cut unexpectedly.
 */
function defaultLimit(widget: EffectiveWidget): number | undefined {
  if (
    widget.groupBy.length === 0 ||
    UNGROUPED_LIMIT_DISPLAY_TYPES.has(widget.displayType) ||
    widget.displayType === "text"
  ) {
    return undefined;
  }
  return Math.max(
    1,
    Math.floor(
      MAX_GROUPED_CHART_SERIES / Math.max(widget.aggregates.length, 1),
    ),
  );
}

function toLayout(
  layout: z.infer<typeof ParamWidgetLayout>,
  displayType: string,
): WidgetLayout {
  return { ...layout, minH: minHeight(displayType) };
}

function buildQuery(
  widget: EffectiveWidget,
  id?: string,
): DashboardWidgetQueryWrite {
  return {
    ...(id === undefined ? {} : { id }),
    name: "",
    aggregates: widget.aggregates,
    columns: widget.groupBy,
    fields: [...widget.groupBy, ...widget.aggregates],
    conditions: widget.query ?? "",
    orderby: widget.sort ?? defaultOrderby(widget),
  };
}

/**
 * Grouped widgets sort by their first aggregate, descending, by default, like
 * the CLI's `dashboard widget add`. Without an orderby, a grouped chart has no
 * way to pick its top groups.
 */
function defaultOrderby(widget: EffectiveWidget): string {
  const [first] = widget.aggregates;
  return widget.widgetType !== "issue" &&
    widget.groupBy.length > 0 &&
    first !== undefined
    ? `-${first}`
    : "";
}

/** Builds the create payload of a new widget, without its layout when none is given. */
export function buildNewWidget(
  input: NewDashboardWidget,
): DashboardWidgetWrite {
  const widget: EffectiveWidget = {
    ...input,
    aggregates: input.aggregates ?? [],
    groupBy: input.groupBy ?? [],
  };
  assertValidWidget(widget);
  const limit = input.limit ?? defaultLimit(widget);
  return {
    title: input.title,
    displayType: input.displayType,
    ...(input.description === undefined
      ? {}
      : { description: input.description }),
    ...(input.widgetType === undefined ? {} : { widgetType: input.widgetType }),
    ...(limit === undefined ? {} : { limit }),
    ...(input.layout === undefined
      ? {}
      : { layout: toLayout(input.layout, input.displayType) }),
    queries: input.displayType === "text" ? [] : [buildQuery(widget)],
  };
}

const QUERY_FIELDS = ["aggregates", "groupBy", "query", "sort"] as const;

/**
 * Sentry's alias for an aggregate, which saved sorts use, such as `count`
 * for `count()` and `p95_transaction_duration` for `p95(transaction.duration)`.
 * Mirrors `get_function_alias` in Sentry's `search/events/fields.py`.
 */
function fieldAlias(field: string): string {
  const match = /^(\w+)\((.*)\)$/.exec(field);
  if (!match) {
    return field;
  }
  const columns = (match[2] ?? "")
    .split(",")
    .map((column) => column.trim())
    .filter((column) => column !== "")
    .join("_")
    .replace(/\W/g, "_");
  return `${match[1]}_${columns}`.replace(/_+$/, "");
}

/**
 * Builds the update payload of one existing widget. Fields the change omits are
 * left out, so Sentry keeps them, along with the query ID and its saved
 * transformations.
 */
export function buildWidgetChange(
  existing: DashboardWidget,
  change: DashboardWidgetChange,
): DashboardWidgetWrite {
  const title = change.title ?? existing.title;
  const changesQuery = QUERY_FIELDS.some(
    (field) => change[field] !== undefined,
  );
  const [query, ...otherQueries] = existing.queries;
  if (changesQuery && otherQueries.length > 0) {
    throw widgetError(
      title,
      "it has several queries, so its query fields cannot be edited here. Remove it and add a replacement instead.",
    );
  }
  const displayType = change.displayType ?? existing.displayType ?? "";
  const aggregates = change.aggregates ?? query?.aggregates ?? [];
  // Sentry clears a text widget's widgetType, so a stored one is ignored.
  const widgetType =
    change.widgetType ??
    (displayType === "text" ? undefined : existing.widgetType);
  // A sort on a field the widget no longer selects would break it. Issue
  // sorts name a ranking, not a field, so they survive query edits.
  const previousSort = query?.orderby ?? "";
  const sortedField = previousSort.replace(/^-/, "");
  const keepsSort =
    (change.aggregates === undefined && change.groupBy === undefined) ||
    (widgetType === "issue" && ISSUE_SORTS.has(previousSort)) ||
    [...(change.groupBy ?? query?.columns ?? []), ...aggregates].some(
      (field) => field === sortedField || fieldAlias(field) === sortedField,
    );
  // Sentry drops the queries of a widget that becomes a text widget.
  const widget: EffectiveWidget =
    displayType === "text" && change.displayType !== undefined
      ? {
          ...change,
          title,
          displayType,
          aggregates: change.aggregates ?? [],
          groupBy: change.groupBy ?? [],
        }
      : {
          title,
          description: change.description ?? existing.description,
          displayType,
          widgetType,
          aggregates,
          groupBy: change.groupBy ?? query?.columns ?? [],
          query: change.query ?? query?.conditions,
          sort: change.sort ?? (keepsSort ? previousSort : undefined),
          layout: change.layout,
        };
  assertValidWidget(widget);

  // A new display type can need a taller widget, and sets its minimum height.
  const currentLayout = readLayout(existing.layout);
  const layout =
    change.layout ??
    (change.displayType !== undefined && currentLayout
      ? {
          ...currentLayout,
          h: Math.max(currentLayout.h, minHeight(displayType)),
        }
      : undefined);
  // Sentry checks a written widget's limit against the display type and
  // queries in the request alone, not the saved widget, so a write that
  // changes them names the display type and limit too.
  const regroups = changesQuery || change.displayType !== undefined;
  const savedLimit = existing.limit ?? undefined;
  const limit =
    change.limit ??
    (!regroups || displayType === "text"
      ? undefined
      : savedLimit === undefined
        ? defaultLimit(widget)
        : Math.min(savedLimit, maxLimit(displayType)));
  return {
    id: String(existing.id),
    ...(change.title === undefined ? {} : { title: change.title }),
    ...(change.description === undefined
      ? {}
      : { description: change.description }),
    ...(regroups && displayType !== "" ? { displayType } : {}),
    ...(change.widgetType === undefined
      ? {}
      : { widgetType: change.widgetType }),
    ...(limit === undefined ? {} : { limit }),
    ...(layout === undefined ? {} : { layout: toLayout(layout, displayType) }),
    ...(changesQuery
      ? {
          queries: [
            query ? buildQueryChange(widget, query) : buildQuery(widget),
          ],
        }
      : {}),
  };
}

/**
 * Builds the update payload of an existing query. It leaves out the legend
 * name, so Sentry keeps it. Fields the widget still selects keep their saved
 * order and aliases, and new ones go at the end.
 */
function buildQueryChange(
  widget: EffectiveWidget,
  existing: DashboardWidget["queries"][number],
): DashboardWidgetQueryWrite {
  const { name: _name, ...query } = buildQuery(
    widget,
    existing.id === undefined ? undefined : String(existing.id),
  );
  const selected = new Set(query.fields);
  const kept = new Set(existing.fields.filter((field) => selected.has(field)));
  const fields = [
    ...kept,
    ...(query.fields ?? []).filter((field) => !kept.has(field)),
  ];
  const aliases = new Map(
    existing.fields.map((field, index) => [
      field,
      existing.fieldAliases?.[index] ?? "",
    ]),
  );
  // Sent whenever the query had aliases, so dropping every aliased field
  // clears them instead of leaving them on the new fields.
  const hadAliases = (existing.fieldAliases ?? []).some(
    (alias) => alias !== "",
  );
  return {
    ...query,
    fields,
    ...(hadAliases
      ? { fieldAliases: fields.map((field) => aliases.get(field) ?? "") }
      : {}),
  };
}

function readLayout(
  layout: Record<string, unknown> | null | undefined,
): { x: number; y: number; w: number; h: number } | null {
  const { x, y, w, h } = layout ?? {};
  return typeof x === "number" &&
    typeof y === "number" &&
    typeof w === "number" &&
    typeof h === "number"
    ? { x, y, w, h }
    : null;
}

/**
 * Gives each widget without a layout a slot below every placed widget, filling
 * rows left to right, the way a person adds widgets in the dashboard editor.
 */
export function assignWidgetLayouts(
  placed: Array<Record<string, unknown> | null | undefined>,
  widgets: DashboardWidgetWrite[],
): DashboardWidgetWrite[] {
  let rowY = 0;
  for (const layout of [...placed, ...widgets.map((widget) => widget.layout)]) {
    const read = readLayout(layout);
    if (read) {
      rowY = Math.max(rowY, read.y + read.h);
    }
  }
  let cursorX = 0;
  let rowHeight = 0;
  return widgets.map((widget) => {
    if (widget.layout) {
      return widget;
    }
    const displayType = widget.displayType ?? "";
    const size = DEFAULT_SIZES[displayType] ?? FALLBACK_SIZE;
    if (cursorX + size.w > GRID_COLUMNS) {
      rowY += rowHeight;
      cursorX = 0;
      rowHeight = 0;
    }
    const layout = {
      x: cursorX,
      y: rowY,
      ...size,
      minH: minHeight(displayType),
    };
    cursorX += size.w;
    rowHeight = Math.max(rowHeight, size.h);
    return { ...widget, layout };
  });
}

/** Throws for a dashboard that Sentry does not let anyone edit. */
export function assertEditableDashboard(dashboard: Dashboard): void {
  if (dashboard.prebuiltId !== null && dashboard.prebuiltId !== undefined) {
    throw new UserInputError(
      `Dashboard "${dashboard.title}" is a prebuilt Sentry dashboard and cannot be changed. Use create_dashboard to build an editable copy.`,
    );
  }
}

/** Throws when a dashboard would go over Sentry's widget limit. */
export function assertWidgetCount(count: number): void {
  if (count > MAX_DASHBOARD_WIDGETS) {
    throw new UserInputError(
      `A dashboard holds at most ${MAX_DASHBOARD_WIDGETS} widgets; this change leaves ${count}.`,
    );
  }
}

/**
 * Run a dashboard write and make its errors point at widgets by title.
 *
 * Sentry reports widget errors by their position in the request, which the
 * caller never sees, and returns a bare 403 when an existing dashboard limits
 * who can edit it. A new dashboard has no edit access settings yet, so
 * `creating` leaves that hint out. Keeps the original error types, so they
 * stay expected 4xx errors.
 */
export async function withDashboardWriteErrors<T>(
  write: () => Promise<T>,
  widgetTitles: string[] = [],
  { creating = false }: { creating?: boolean } = {},
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof ApiValidationError) {
      const body = error.responseBody;
      const widgetErrors =
        isPlainObject(body) && Array.isArray(body["widgets"])
          ? body["widgets"]
          : [];
      const lines = widgetErrors.flatMap((detail, index) =>
        isPlainObject(detail) && Object.keys(detail).length > 0
          ? [
              `Widget "${widgetTitles[index] ?? index}": ${JSON.stringify(detail)}`,
            ]
          : [],
      );
      if (lines.length > 0) {
        error.message += `\n${lines.join("\n")}`;
      }
    } else if (
      !creating &&
      error instanceof ApiPermissionError &&
      !error.isInsufficientScopeError()
    ) {
      error.message +=
        "\nThis dashboard limits who can edit it. Its creator or an organization Owner can grant edit access in the dashboard's Edit Access settings. Retrying with the same token will not help.";
    }
    throw error;
  }
}
