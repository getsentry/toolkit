import {
  OUTCOMES_MAX_BUCKETS,
  outcomesIntervalToSeconds,
} from "@sentry/toolkit-core/stats-period";
import type { SentryContext } from "../../context.js";
import { getDroppedEvents } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import {
  choiceParser,
  parseText,
  textParser,
} from "../../lib/completion-target.js";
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
import {
  type TimeRange,
  type TimeRangeApiParams,
  timeRangeToApiParams,
  timeRangeToSeconds,
} from "../../lib/time-range.js";

const { parse: parseDataset, names: DATASET_NAMES } = buildDatasetParser([
  "errors",
  "spans",
  "logs",
  "tracemetrics",
]);

type AnalyticsFlags = {
  dataset: ReturnType<typeof parseDataset>;
  period: TimeRange;
  interval?: string;
  outcome?: (typeof DROP_OUTCOMES)[number];
  reason?: string;
  json?: boolean;
  fields?: string[];
};

/** Validate `--interval` as a bucket size Sentry's Outcomes queries take. */
function parseInterval(value: string): string {
  if (outcomesIntervalToSeconds(value) === undefined) {
    throw new ValidationError(
      `Invalid interval "${value}". Use whole minutes, at most 1d, that divide a day evenly, such as 5m, 1h, 6h, or 1d.`,
      "interval",
    );
  }
  return value;
}

/**
 * Reject an interval that splits the range into more buckets than Outcomes
 * returns. Sentry answers that with an empty response, not an error. Buckets
 * align to whole intervals, so the range may gain one at its start.
 */
function checkBucketCount(interval: string, range: TimeRangeApiParams): void {
  const seconds = timeRangeToSeconds(
    range.statsPeriod
      ? { type: "relative", period: range.statsPeriod }
      : { type: "absolute", start: range.start, end: range.end },
  );
  const intervalSeconds = outcomesIntervalToSeconds(interval);
  if (seconds === undefined || intervalSeconds === undefined) {
    return;
  }
  if (Math.ceil(seconds / intervalSeconds) + 1 > OUTCOMES_MAX_BUCKETS) {
    throw new ValidationError(
      `Interval ${interval} splits the period into more than ${OUTCOMES_MAX_BUCKETS} buckets. Use a larger --interval or a shorter --period.`,
      "interval",
    );
  }
}

export const analyticsCommand = buildCommand({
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
      "With --interval, each row also gets its volume per time bucket: a Trend " +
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
        run: "event analytics my-org/my-project --period 24h --interval 1h",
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
      interval: {
        kind: "parsed",
        parse: textParser(parseInterval),
        placeholder: "interval",
        brief: "Time bucket size for a series per row, such as 1h",
        optional: true,
      },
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
    aliases: { ...PERIOD_ALIASES, d: "dataset", i: "interval" },
  },
  async *func(
    this: SentryContext,
    flags: AnalyticsFlags,
    target: ProjectBoundTarget,
  ) {
    const { org, project } = await target.resolved;

    const range = timeRangeToApiParams(flags.period);
    if (flags.interval) {
      checkBucketCount(flags.interval, range);
    }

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
          interval: flags.interval,
          outcome: flags.outcome,
          reason: flags.reason,
        }),
    );

    const rows: EventOutcomeRow[] = summarizeEventOutcomes(response, {
      series: flags.interval !== undefined,
    });
    yield new CommandOutput(rows);
    if (rows.every((row) => row.outcome === ACCEPTED_OUTCOME)) {
      const matching = flags.outcome || flags.reason ? " matching" : "";
      return { hint: `No${matching} dropped events for ${org}/${project}.` };
    }
    return undefined;
  },
});
