import { OUTCOMES_MAX_BUCKETS } from "@sentry/toolkit-core/stats-period";
import type { SentryContext } from "../../context.js";
import { getDroppedEvents } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import { choiceParser, parseText } from "../../lib/completion-target.js";
import { buildDatasetParser } from "../../lib/datasets.js";
import { ValidationError } from "../../lib/errors.js";
import {
  LIST_PERIOD_FLAG,
  PERIOD_ALIASES,
  PROJECT_TARGET_BRIEF,
} from "../../lib/list-command.js";
import { arrayOf, CommandOutput } from "../../lib/formatters/output.js";
import {
  ACCEPTED_OUTCOME,
  DROP_OUTCOMES,
  type EventOutcomeRow,
  formatEventOutcomes,
  summarizeEventOutcomes,
} from "../../lib/formatters/event-outcomes.js";
import { EventOutcomeRowSchema } from "../../generated/output-schemas/event.js";
import { withProgress } from "../../lib/polling.js";
import { fetchProjectId } from "../../lib/resolve-target.js";
import {
  type ProjectBoundTarget,
  projectBoundTarget,
} from "../../lib/target-positional.js";
import { type TimeRange, timeRangeToApiParams } from "../../lib/time-range.js";
import {
  resolveTimeSeriesInterval,
  TIME_SERIES_ALIASES,
  TIME_SERIES_FLAG,
  type TimeSeriesLimits,
  timeSeriesFlagInterval,
} from "../../lib/time-series.js";

const { parse: parseDataset, names: DATASET_NAMES } = buildDatasetParser([
  "errors",
  "spans",
  "logs",
  "tracemetrics",
]);

type AnalyticsFlags = {
  dataset: ReturnType<typeof parseDataset>;
  period: TimeRange;
  "time-series"?: string;
  /** Alias of `--time-series` */
  interval?: string;
  outcome?: (typeof DROP_OUTCOMES)[number];
  reason?: string;
  json?: boolean;
  fields?: string[];
};

/**
 * Buckets Sentry's Outcomes queries accept (`get_constrained_date_range` in
 * src/sentry/snuba/sessions_v2.py): whole minutes, and at most
 * OUTCOMES_MAX_BUCKETS of them, less one because buckets align to whole
 * intervals and the range may gain one at its start. Past that limit Sentry
 * answers with an empty response, not an error.
 */
const OUTCOMES_TIME_SERIES_LIMITS: TimeSeriesLimits = {
  minIntervalSeconds: 60,
  maxBuckets: OUTCOMES_MAX_BUCKETS - 1,
};

export const analyticsCommand = buildCommand({
  exposure: "exposed",
  docs: {
    brief: "Analytics for events Sentry accepted and dropped",
    fullDescription:
      "Aggregate analytics for events Sentry received: the accepted volume, " +
      "then the events dropped before storage (rate-limited, filtered, " +
      "invalid, abuse, client-discarded, cardinality-limited), one row per " +
      "outcome and reason with each slice's share of total volume.\n\n" +
      "Unlike 'event list', which returns individual stored events, this shows " +
      "only aggregate counts — dropped events have no stored detail to list.\n\n" +
      "Drops are either intentional (user-configured, e.g. sampling or inbound " +
      "filters) or unintentional (e.g. quota, abuse) — shown in the Tags column " +
      "and the JSON `tags` field.\n\n" +
      "With --time-series, each row also gets its volume per time bucket: a Trend " +
      "sparkline, and the JSON `series` field. --outcome and --reason count only " +
      "matching drops; the accepted volume is always complete.\n\n" +
      "Target the project with <org>/<project>, or omit it to detect from your " +
      "config or a local DSN.",
    examples: [
      {
        description: "Accepted and dropped event analytics for a project",
        run: "event analytics my-org/my-project",
      },
      {
        description: "Analytics for a different dataset",
        run: "event analytics my-org/my-project --dataset spans",
      },
      {
        description: "Widen the time range",
        run: "event analytics my-org/my-project --period 7d",
      },
      {
        description: "Hourly time series of the last day",
        run: "event analytics my-org/my-project --period 24h --time-series 1h",
      },
      {
        description: "Only drops from spike protection",
        run: "event analytics my-org/my-project --outcome rate_limited --reason spike_protection",
      },
      {
        description: "Select specific JSON fields",
        run: "event analytics my-org/my-project --json --fields outcome,reason,events",
      },
    ],
  },
  output: {
    human: formatEventOutcomes,
    schema: arrayOf(EventOutcomeRowSchema),
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/project",
          brief: PROJECT_TARGET_BRIEF,
          parse: projectBoundTarget,
          optional: true,
        },
      ],
    },
    flags: {
      dataset: {
        kind: "parsed",
        parse: choiceParser(DATASET_NAMES, parseDataset),
        brief: `Dropped-data type: ${DATASET_NAMES.join(", ")}`,
        default: "errors",
      },
      period: LIST_PERIOD_FLAG,
      "time-series": TIME_SERIES_FLAG,
      // Stricli aliases are single letters, so the long --interval spelling
      // is its own flag with the same parser, merged into --time-series.
      interval: { ...TIME_SERIES_FLAG, brief: "Alias of --time-series" },
      outcome: {
        kind: "enum",
        values: DROP_OUTCOMES,
        brief: "Count only drops with this outcome",
        optional: true,
      },
      reason: {
        kind: "parsed",
        parse: parseText,
        placeholder: "reason",
        brief: "Count only drops with this reason, such as spike_protection",
        optional: true,
      },
    },
    aliases: {
      ...PERIOD_ALIASES,
      ...TIME_SERIES_ALIASES,
      d: "dataset",
      i: "interval",
    },
  },
  async *func(
    this: SentryContext,
    flags: AnalyticsFlags,
    target: ProjectBoundTarget,
  ) {
    if (flags["time-series"] !== undefined && flags.interval !== undefined) {
      throw new ValidationError(
        "--interval is an alias of --time-series. Pass only one of them.",
        "interval",
      );
    }
    const { org, project } = await target.resolved;

    const timeSeries = flags["time-series"] ?? flags.interval;
    const range = timeRangeToApiParams(flags.period);
    const interval =
      timeSeries === undefined
        ? undefined
        : resolveTimeSeriesInterval(
            range,
            timeSeriesFlagInterval(timeSeries),
            OUTCOMES_TIME_SERIES_LIMITS,
          );

    // The events-dropped `project` param takes a numeric ID, and the command
    // sends no query — a missing ID would widen the request to every project.
    // strict resolution errors on a bad lookup instead of silently doing that.
    const projectId = await fetchProjectId(org, project, { strict: true });

    const response = await withProgress(
      { message: "Fetching event analytics...", json: flags.json },
      () =>
        getDroppedEvents(org, {
          dataset: flags.dataset,
          projectId: projectId === undefined ? undefined : String(projectId),
          ...range,
          interval,
          outcome: flags.outcome,
          reason: flags.reason,
        }),
    );

    const rows: EventOutcomeRow[] = summarizeEventOutcomes(response, {
      series: interval !== undefined,
    });
    yield new CommandOutput(rows);
    if (rows.every((row) => row.outcome === ACCEPTED_OUTCOME)) {
      const matching = flags.outcome || flags.reason ? " matching" : "";
      return { hint: `No${matching} dropped events for ${org}/${project}.` };
    }
    return undefined;
  },
});
