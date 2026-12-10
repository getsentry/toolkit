import { parseSearch } from "@sentry/search-syntax/parser";
import { FilterType, TermOperator, Token } from "@sentry/search-syntax/tokens";
import { OUTCOMES_MAX_BUCKETS } from "@sentry/toolkit-core/stats-period";
import type { SentryContext } from "../../context.js";
import { getDroppedEvents } from "../../lib/api-client.js";
import { buildCommand } from "../../lib/command.js";
import { choiceParser } from "../../lib/completion-target.js";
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
  query?: DropFilter;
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

type DropOutcome = (typeof DROP_OUTCOMES)[number];

/** The drop filters `events-dropped` takes: one outcome and one reason. */
type DropFilter = { outcome?: DropOutcome; reason?: string };

const QUERY_SYNTAX = "outcome:<outcome> and/or reason:<reason>";

function isDropOutcome(value: string): value is DropOutcome {
  return (DROP_OUTCOMES as readonly string[]).includes(value);
}

/**
 * Parse `--query` with the shared search parser into the endpoint's
 * `outcome` and `reason` params. `events-dropped` takes one exact value for
 * each and no search query, so negation, OR, lists, wildcards, free text and
 * other keys are rejected rather than silently dropped.
 */
export function parseDropQuery(query: string): DropFilter {
  const tokens = parseSearch(query);
  if (!tokens) {
    throw new ValidationError(`Couldn't parse the query "${query}".`, "query");
  }
  const filter: DropFilter = {};
  for (const token of tokens) {
    if (token.type === Token.SPACES) {
      continue;
    }
    const term = token.text.trim();
    const unsupported = new ValidationError(
      `Unsupported query term "${term}". Use ${QUERY_SYNTAX}, each at most once, with one exact value (no negation, OR, lists, or wildcards).`,
      "query",
    );
    if (
      token.type !== Token.FILTER ||
      token.filter !== FilterType.TEXT ||
      token.negated ||
      token.operator !== TermOperator.DEFAULT ||
      token.key.type !== Token.KEY_SIMPLE ||
      token.value.type !== Token.VALUE_TEXT
    ) {
      throw unsupported;
    }
    const key = token.key.value;
    const { value } = token.value;
    if (
      (key !== "outcome" && key !== "reason") ||
      filter[key] !== undefined ||
      !value ||
      value.includes("*")
    ) {
      throw unsupported;
    }
    if (key === "reason") {
      filter.reason = value;
    } else if (isDropOutcome(value)) {
      filter.outcome = value;
    } else {
      throw new ValidationError(
        `Unknown outcome "${value}". Use one of: ${DROP_OUTCOMES.join(", ")}.`,
        "query",
      );
    }
  }
  return filter;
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
      "With --time-series, each row also gets its volume per time bucket: a Trend " +
      "sparkline, and the JSON `series` field. --query counts only drops that " +
      "match outcome:<outcome> and/or reason:<reason>; the accepted volume is " +
      "always complete.\n\n" +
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
        run: 'event analytics my-org/my-project -q "outcome:rate_limited reason:spike_protection"',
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
      query: {
        kind: "parsed",
        parse: parseDropQuery,
        brief: `Count only matching drops: ${QUERY_SYNTAX}, such as reason:spike_protection`,
        optional: true,
      },
    },
    aliases: {
      ...PERIOD_ALIASES,
      ...TIME_SERIES_ALIASES,
      d: "dataset",
      q: "query",
    },
  },
  async *func(
    this: SentryContext,
    flags: AnalyticsFlags,
    target: ProjectBoundTarget,
  ) {
    const { org, project } = await target.resolved;

    const range = timeRangeToApiParams(flags.period);
    const interval =
      flags["time-series"] === undefined
        ? undefined
        : resolveTimeSeriesInterval(
            range,
            timeSeriesFlagInterval(flags["time-series"]),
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
          outcome: flags.query?.outcome,
          reason: flags.query?.reason,
        }),
    );

    const rows: EventOutcomeRow[] = summarizeEventOutcomes(response, {
      series: interval !== undefined,
    });
    yield new CommandOutput(rows);
    if (rows.every((row) => row.outcome === ACCEPTED_OUTCOME)) {
      const matching =
        flags.query?.outcome || flags.query?.reason ? " matching" : "";
      return { hint: `No${matching} dropped events for ${org}/${project}.` };
    }
    return undefined;
  },
});
