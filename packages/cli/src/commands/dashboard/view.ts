/**
 * sentry dashboard view
 *
 * View a dashboard with rendered widget data (sparklines, tables, big numbers).
 * Supports --refresh for auto-refreshing live display.
 */

import type { SentryContext } from "../../context.js";
import {
  type DashboardDroppedData,
  getDashboard,
  listTimeseriesAnnotations,
  queryAllWidgets,
  queryDashboardDroppedData,
} from "../../lib/api-client.js";
import { annotationScopesForDatasets } from "../../lib/annotation-scope.js";
import { openInBrowser } from "../../lib/browser.js";
import { buildCommand } from "../../lib/command.js";
import { textParser } from "../../lib/completion-target.js";
import type { DashboardViewData } from "../../lib/formatters/dashboard.js";
import { createDashboardViewRenderer } from "../../lib/formatters/dashboard.js";
import { ClearScreen, CommandOutput } from "../../lib/formatters/output.js";
import {
  applyFreshFlag,
  FRESH_ALIASES,
  FRESH_FLAG,
} from "../../lib/list-command.js";
import { logger } from "../../lib/logger.js";
import {
  abortableSleep,
  parsePollInterval,
  withProgress,
} from "../../lib/polling.js";
import { resolveOrgRegion } from "../../lib/region.js";
import { buildDashboardUrl } from "../../lib/sentry-web-urls.js";
import type { GraphicsRendererPreference } from "../../lib/sixel.js";
import {
  formatTimeRangeFlag,
  PERIOD_BRIEF,
  parsePeriod,
  TIME_RANGE_24H,
  type TimeRange,
  timeRangeToApiParams,
  timeRangeToSeconds,
} from "../../lib/time-range.js";
import {
  type DashboardWidget,
  mapWidgetTypeToDataset,
  type WidgetDataResult,
} from "../../types/dashboard.js";
import { type DashboardArguments, dashboardArguments } from "./arguments.js";
import { withDashboardErrors } from "./resolve.js";
import { DashboardViewOutputSchema } from "../../generated/output-schemas/dashboard.js";
import { sentry } from "../../lib/app-identity.js";

/** Default auto-refresh interval in seconds */
const DEFAULT_REFRESH_INTERVAL = 60;

/** Minimum auto-refresh interval in seconds (avoid rate limiting) */
const MIN_REFRESH_INTERVAL = 10;

type ViewFlags = {
  readonly web: boolean;
  readonly fresh: boolean;
  readonly refresh?: number;
  readonly period?: TimeRange;
  readonly renderer: GraphicsRendererPreference;
  readonly "no-graphics-cap": boolean;
  readonly annotations?: boolean;
  readonly json: boolean;
  readonly fields?: string[];
};

/**
 * Parse --refresh flag value.
 * Supports: -r (empty string → 60s default), -r 30 (explicit interval in seconds)
 */
function parseRefresh(value: string): number {
  if (value === "") {
    return DEFAULT_REFRESH_INTERVAL;
  }
  return parsePollInterval(value, {
    flag: "--refresh",
    min: MIN_REFRESH_INTERVAL,
  });
}

/**
 * Build the DashboardViewData from a dashboard and its widget query results.
 */
function buildViewData(
  dashboard: {
    id: string;
    title: string;
    dateCreated?: string | undefined;
    environment?: string[] | undefined;
  },
  widgetResults: Map<number, WidgetDataResult>,
  widgets: DashboardWidget[],
  opts: {
    period: string;
    rendererPreference: GraphicsRendererPreference;
    graphicsCap: boolean;
    url: string;
    droppedData: DashboardDroppedData[];
    annotations?: DashboardAnnotation[];
  },
): DashboardViewData {
  return {
    id: dashboard.id,
    title: dashboard.title,
    period: opts.period,
    fetchedAt: new Date().toISOString(),
    url: opts.url,
    dateCreated: dashboard.dateCreated,
    environment: dashboard.environment,
    rendererPreference: opts.rendererPreference,
    graphicsCap: opts.graphicsCap,
    widgets: widgets.map((w, i) => ({
      title: w.title,
      displayType: w.displayType,
      widgetType: w.widgetType,
      description: (w as Record<string, unknown>)["description"] as
        | string
        | undefined,
      layout: w.layout,
      queries: w.queries,
      data: widgetResults.get(i) ?? {
        type: "error" as const,
        message: "No data returned",
      },
    })),
    ...(opts.droppedData.length > 0 ? { droppedData: opts.droppedData } : {}),
    ...(opts.annotations ? { annotations: opts.annotations } : {}),
  };
}

/** The overlay fields shown for a dashboard annotation. */
type DashboardAnnotation = {
  startTimestamp: string;
  annotationType: string;
  title: string;
  description: string;
};

/**
 * Annotations overlapping the dashboard's window, scoped to its widgets'
 * datasets plus `global`. Returns undefined when --annotations is off.
 */
async function fetchDashboardAnnotations(
  orgSlug: string,
  widgets: DashboardWidget[],
  timeParams: Record<string, string | undefined>,
): Promise<DashboardAnnotation[]> {
  const datasets = widgets
    .map((w) => mapWidgetTypeToDataset(w.widgetType))
    .filter((d): d is NonNullable<typeof d> => d !== null);
  const page = await listTimeseriesAnnotations(orgSlug, {
    scope: annotationScopesForDatasets(datasets),
    limit: 100,
    ...timeParams,
  });
  return page.data.map((row) => ({
    startTimestamp: row.startTimestamp,
    annotationType: row.annotationType,
    title: row.title,
    description: row.description,
  }));
}

/**
 * Resolve the effective time range for a dashboard view.
 *
 * Priority: explicit --period flag > dashboard's saved period > 24h default.
 * Dashboard period is a raw string from the API that needs parsing.
 */
function resolveViewTimeRange(
  flagPeriod: TimeRange | undefined,
  dashboardPeriod: string | null | undefined,
): TimeRange {
  if (flagPeriod) {
    return flagPeriod;
  }
  return dashboardPeriod ? parsePeriod(dashboardPeriod) : TIME_RANGE_24H;
}

export const viewCommand = buildCommand({
  streams: { flag: "refresh" },
  docs: {
    brief: "View a dashboard",
    fullDescription:
      "View a Sentry dashboard with rendered widget data.\n\n" +
      "Fetches actual data for each widget and displays sparkline charts,\n" +
      "tables, and big numbers in the terminal.\n\n" +
      "The dashboard can be specified by numeric ID or title.",
    examples: [
      {
        description: "View a dashboard by title",
        run: "dashboard view 'Frontend Performance'",
      },
      {
        description: "View a dashboard by ID",
        run: "dashboard view 12345",
      },
      {
        description: "View by ID in an explicit organization",
        run: "dashboard view my-org/12345",
      },
      {
        description: "Include project context in the same argument",
        run: "dashboard view my-org/my-project/12345",
      },
      {
        description:
          "Pass the organization separately, e.g. for titles that contain a slash",
        run: 'dashboard view my-org/ "incidents/2026"',
      },
      {
        description: "Override the time period",
        run: "dashboard view 12345 --period 7d",
      },
      {
        description: "Render charts with sixel graphics",
        run: "dashboard view 12345 --renderer sixel",
      },
      {
        description: "Auto-refresh every 30 seconds",
        run: "dashboard view 'Backend Performance' --refresh 30",
      },
      {
        description: "Output as JSON",
        run: "dashboard view 12345 --json",
      },
      {
        description: "Open in the browser",
        run: "dashboard view 12345 -w",
      },
    ],
  },
  output: {
    human: createDashboardViewRenderer,
    jsonExclude: ["rendererPreference", "graphicsCap"],
    schema: DashboardViewOutputSchema,
  },
  parameters: {
    positional: dashboardArguments({
      placeholder: "org/project/dashboard",
      usageHint: () => sentry`dashboard view <org>/ <id>`,
    }),
    flags: {
      web: {
        kind: "boolean",
        brief: "Open in browser",
        default: false,
      },
      fresh: FRESH_FLAG,
      refresh: {
        kind: "parsed",
        parse: textParser(parseRefresh),
        brief: "Auto-refresh interval in seconds (default: 60, min: 10)",
        optional: true,
        inferEmpty: true,
      },
      period: {
        kind: "parsed",
        parse: parsePeriod,
        brief: PERIOD_BRIEF,
        optional: true,
      },
      renderer: {
        kind: "enum",
        values: ["auto", "kitty", "sixel"],
        brief: "Graphics renderer (falls back to auto when unavailable)",
        default: "auto",
      },
      "no-graphics-cap": {
        kind: "boolean",
        brief:
          "Use the terminal-native graphics width (may fall back to ASCII for very large dashboards)",
        default: false,
      },
      annotations: {
        kind: "boolean",
        brief:
          "List external events (deploys, outages, feature flags) overlapping the dashboard's period.",
        optional: true,
      },
    },
    aliases: {
      ...FRESH_ALIASES,
      w: "web",
      r: "refresh",
      t: "period",
    },
  },
  async *func(
    this: SentryContext,
    flags: ViewFlags,
    target: DashboardArguments,
  ) {
    applyFreshFlag(flags);
    const { orgSlug, dashboardId } = await target.resolved;
    const url = buildDashboardUrl(orgSlug, dashboardId);

    if (flags.web) {
      await openInBrowser(url, "dashboard");
      return;
    }

    // Fetch the dashboard definition (widget structure)
    const dashboard = await withDashboardErrors(
      {
        orgSlug,
        dashboardId,
        operation: "view",
      },
      () =>
        withProgress(
          { message: "Fetching dashboard...", json: flags.json },
          () => getDashboard(orgSlug, dashboardId),
        ),
    );

    const regionUrl = await resolveOrgRegion(orgSlug);
    const timeRange = resolveViewTimeRange(flags.period, dashboard.period);
    const periodSeconds = timeRangeToSeconds(timeRange);
    // WidgetQueryOptions uses `period` (not `statsPeriod`) for the relative field
    const widgetTimeOpts =
      timeRange.type === "relative"
        ? { period: timeRange.period }
        : { start: timeRange.start, end: timeRange.end };
    const widgets = dashboard.widgets ?? [];

    if (flags.refresh !== undefined) {
      // ── Refresh mode: poll and re-render ──
      const interval = flags.refresh;
      if (!flags.json) {
        logger.info(
          `Auto-refreshing dashboard every ${interval}s. Press Ctrl+C to stop.`,
        );
      }

      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop);

      // Library mode: honor external abort signal (e.g., consumer break)
      const externalSignal = (this.process as { abortSignal?: AbortSignal })
        .abortSignal;
      if (externalSignal) {
        externalSignal.addEventListener("abort", stop, { once: true });
      }

      let isFirstRender = true;

      try {
        while (!controller.signal.aborted) {
          // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
          const [widgetData, droppedData, annotations] = await Promise.all([
            queryAllWidgets(regionUrl, orgSlug, dashboard, {
              ...widgetTimeOpts,
              periodSeconds,
            }),
            queryDashboardDroppedData(orgSlug, dashboard, widgetTimeOpts),
            flags.annotations
              ? fetchDashboardAnnotations(
                  orgSlug,
                  widgets,
                  timeRangeToApiParams(timeRange),
                )
              : undefined,
          ]);

          // Build output data before clearing so clear→render is instantaneous
          const viewData = buildViewData(dashboard, widgetData, widgets, {
            period: formatTimeRangeFlag(timeRange),
            rendererPreference: flags.renderer,
            graphicsCap: !flags["no-graphics-cap"],
            url,
            droppedData,
            ...(annotations ? { annotations } : {}),
          });

          if (!isFirstRender) {
            yield new ClearScreen();
          }
          isFirstRender = false;

          yield new CommandOutput(viewData);

          // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
          await abortableSleep(interval * 1000, controller.signal);
        }
      } finally {
        process.removeListener("SIGINT", stop);
      }
      return;
    }

    // ── Single fetch mode ──
    const [widgetData, droppedData, annotations] = await withProgress(
      { message: "Querying widget data...", json: flags.json },
      () =>
        Promise.all([
          queryAllWidgets(regionUrl, orgSlug, dashboard, {
            ...widgetTimeOpts,
            periodSeconds,
          }),
          queryDashboardDroppedData(orgSlug, dashboard, widgetTimeOpts),
          flags.annotations
            ? fetchDashboardAnnotations(
                orgSlug,
                widgets,
                timeRangeToApiParams(timeRange),
              )
            : undefined,
        ]),
    );

    yield new CommandOutput(
      buildViewData(dashboard, widgetData, widgets, {
        period: formatTimeRangeFlag(timeRange),
        rendererPreference: flags.renderer,
        graphicsCap: !flags["no-graphics-cap"],
        url,
        droppedData,
        ...(annotations ? { annotations } : {}),
      }),
    );
    return { hint: `Dashboard: ${url}` };
  },
});
