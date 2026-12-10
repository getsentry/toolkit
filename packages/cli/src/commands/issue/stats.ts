/**
 * sentry issue stats
 *
 * An issue's events and affected users over time, as the graph on the issue
 * page shows them. Reads the `events-timeseries` endpoint that `explore
 * --time-series` reads, scoped to the issue's project and `issue.id`.
 */

import { issueChartInterval } from "@sentry/toolkit-core/stats-period";
import type { SentryContext } from "../../context.js";
import { queryEventsTimeSeries } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import { ValidationError } from "../../lib/errors.js";
import { formatTimeSeriesHuman } from "../../lib/formatters/explore-timeseries.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { LIST_PERIOD_FLAG, PERIOD_ALIASES } from "../../lib/list-command.js";
import { withProgress } from "../../lib/polling.js";
import { buildIssueUrl } from "../../lib/sentry-urls.js";
import {
  type TimeRange,
  timeRangeToApiParams,
  timeRangeToSeconds,
} from "../../lib/time-range.js";
import type { EventsTimeSeriesResponse } from "../../lib/api/explore.js";
import type { IssueStatsOutputFields } from "../../output-schemas/issue.js";
import type { WithOutputFields } from "../../output-schemas/output.js";
import { IssueStatsOutputSchema } from "../../generated/output-schemas/issue.js";
import {
  ISSUE_FORMATS_HELP,
  type IssueTarget,
  issuePositional,
} from "./positional.js";

/** The issue page's default range (`DEFAULT_STATS_PERIOD` in Sentry). */
const DEFAULT_PERIOD = "14d";
const EVENTS = "count()";
const USERS = "count_unique(user)";

type StatsFlags = {
  readonly json: boolean;
  /** Time window; defaults to the issue page's 14 days. */
  readonly period: TimeRange;
};

type IssueStatsOutput = WithOutputFields<
  EventsTimeSeriesResponse,
  typeof IssueStatsOutputFields
>;

/** Human output: one chart per series, under the issue's short ID and title. */
function formatIssueStatsHuman(data: IssueStatsOutput): string {
  return formatTimeSeriesHuman(data, `${data.shortId}: ${data.title}`);
}

export const statsCommand = buildCommand({
  docs: {
    brief: "Show an issue's events and users over time",
    fullDescription:
      "Count an issue's events and affected users in time buckets, like the graph on the issue page.\n\n" +
      `--period sets the range (default: ${DEFAULT_PERIOD}). Buckets follow the issue page: 4h for 14 days, 1h for 2 days.\n` +
      "Only error issues are supported: Sentry's public API does not serve the dataset that holds\n" +
      "performance, uptime, cron, and other issues.\n\n" +
      "JSON returns the events-timeseries response with every bucket of the count() and\n" +
      "count_unique(user) series, plus the issue's IDs, title, and URL.\n\n" +
      ISSUE_FORMATS_HELP,
    examples: [
      {
        description: "Chart an issue's events and users over the last 14 days",
        run: "issue stats FRONT-ABC",
      },
      {
        description: "Chart the most recent issue over the last day",
        run: "issue stats @latest --period 24h",
      },
      {
        description: "Get every bucket as JSON",
        run: "issue stats my-org/FRONT-ABC --period 7d --json",
      },
    ],
  },
  output: {
    human: formatIssueStatsHuman,
    schema: IssueStatsOutputSchema,
  },
  parameters: {
    positional: issuePositional({ command: "stats" }),
    flags: {
      period: { ...LIST_PERIOD_FLAG, default: DEFAULT_PERIOD },
    },
    aliases: PERIOD_ALIASES,
  },
  async *func(this: SentryContext, flags: StatsFlags, target: IssueTarget) {
    const { org, issue } = await target.resolved;
    // The errors dataset holds only error issues; any other issue would
    // chart as all zeros there.
    if (
      issue.issueCategory !== undefined &&
      issue.issueCategory !== "error" &&
      issue.type !== "error"
    ) {
      throw new ValidationError(
        `${issue.shortId} is a ${issue.issueCategory} issue. 'issue stats' supports only error issues, ` +
          "because Sentry's public API does not serve the dataset that holds other issue types.",
      );
    }
    const timeParams = timeRangeToApiParams(flags.period);
    // Open-ended ranges get their missing bound in `timeParams`.
    const rangeSeconds = timeRangeToSeconds(
      flags.period.type === "relative"
        ? flags.period
        : { type: "absolute", start: timeParams.start, end: timeParams.end },
    );
    const query = `issue.id:${issue.id}`;
    const response = await withProgress(
      {
        message: `Fetching events and users for ${issue.shortId}...`,
        json: flags.json,
      },
      () =>
        queryEventsTimeSeries(org, {
          fields: [EVENTS, USERS],
          dataset: "errors",
          query,
          projectId:
            issue.project?.id === undefined
              ? undefined
              : Number(issue.project.id),
          interval: issueChartInterval(rangeSeconds ?? 0),
          ...timeParams,
        }),
    );
    yield new CommandOutput({
      ...response,
      dataset: "errors",
      query,
      issueId: issue.id,
      shortId: issue.shortId,
      title: issue.title,
      url: buildIssueUrl(org, issue.id),
    });
  },
});
