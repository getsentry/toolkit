/**
 * The release and global filters saved on a dashboard, shared by the CLI and
 * the MCP server.
 */

/** A saved filter that only applies to widgets of one dataset. */
export interface DashboardGlobalFilter {
  /** Widget type the filter applies to, such as `spans` or `error-events`. */
  dataset: string | null;
  tagKey: string | null;
  /** Search condition, such as `browser.name:[Chrome]`. */
  value: string | null;
}

export interface DashboardFilters {
  releases: string[];
  releaseIds: string[];
  globalFilters: DashboardGlobalFilter[];
}

/** A search condition of a saved filter. */
export interface DashboardFilterCondition {
  condition: string;
  /** Widget type the condition applies to; `null` applies to every widget. */
  dataset: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** Read the `filters` object of Sentry's dashboard response. */
export function readDashboardFilters(
  filters: Readonly<Record<string, unknown>> | null | undefined,
): DashboardFilters {
  const globalFilters = filters?.["globalFilter"];
  return {
    releases: readStrings(filters?.["release"]),
    releaseIds: readStrings(filters?.["releaseId"]),
    globalFilters: Array.isArray(globalFilters)
      ? globalFilters.filter(isRecord).map((filter) => ({
          dataset: readText(filter["dataset"]),
          tagKey: isRecord(filter["tag"])
            ? readText(filter["tag"]["key"])
            : null,
          value: readText(filter["value"]),
        }))
      : [],
  };
}

function matchAny(key: string, values: readonly string[]): string {
  const quoted = values.map((value) => `"${value}"`);
  return `${key}:${quoted.length === 1 ? quoted[0] : `[${quoted.join(",")}]`}`;
}

/**
 * The search conditions of saved filters, in the order Sentry's web UI adds
 * them to a query (`dashboardFiltersToString` in getsentry/sentry).
 */
export function listDashboardFilterConditions({
  releases,
  releaseIds,
  globalFilters,
}: DashboardFilters): DashboardFilterCondition[] {
  const conditions: DashboardFilterCondition[] = [];
  if (releases.length > 0) {
    conditions.push({
      condition: matchAny("release", releases),
      dataset: null,
    });
  }
  if (releaseIds.length > 0) {
    conditions.push({
      condition: matchAny("releaseId", releaseIds),
      dataset: null,
    });
  }
  for (const { dataset, value } of globalFilters) {
    // Without a dataset it matches no widget; without a value it filters nothing
    if (dataset && value) {
      conditions.push({ condition: value, dataset });
    }
  }
  return conditions;
}

/**
 * Add the saved filters that apply to a widget to one of its queries, as
 * Sentry's web UI does (`applyDashboardFiltersToWidget` in getsentry/sentry).
 *
 * @param query - The widget query's own search conditions
 * @param filters - The dashboard's saved filters
 * @param widgetType - The widget's dataset, such as `spans`
 */
export function applyDashboardFilters(
  query: string | null | undefined,
  filters: DashboardFilters,
  widgetType: string | null | undefined,
): string {
  const base = query?.trim() ?? "";
  const conditions = listDashboardFilterConditions(filters)
    .filter(({ dataset }) => dataset === null || dataset === widgetType)
    .map(({ condition }) => condition);
  if (conditions.length === 0) {
    return base;
  }
  // Parentheses keep an OR in the widget's query from escaping the filters
  return [...(base ? [`(${base})`] : []), ...conditions].join(" ");
}
