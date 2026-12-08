/**
 * sentry timeseries-annotation list
 *
 * List organization timeseries annotations overlapping a time window.
 * Read-only: this command does not create, update, or delete annotations,
 * and it does not invent release rows.
 */

import type { SentryContext } from "../../context.js";
import {
  listTimeseriesAnnotations,
  type TimeseriesAnnotationSort,
} from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { choiceParser, parseEnvironment } from "../../lib/completion-target.js";
import {
  advancePaginationState,
  buildPaginationContextKey,
  hasPreviousPage,
  resolveCursor,
} from "../../lib/db/pagination.js";
import { ValidationError } from "../../lib/errors.js";
import { formatTimeseriesAnnotationList } from "../../lib/formatters/timeseries-annotation.js";
import type { TimeseriesAnnotationListResult } from "../../lib/formatters/timeseries-annotation.js";
import { CommandOutput, listOrArrayOf } from "../../lib/formatters/output.js";
import {
  buildListCommand,
  buildListLimitFlag,
  LIST_DEFAULT_LIMIT,
  ORG_ALL_TARGET_BRIEF,
  PERIOD_ALIASES,
  paginationHint,
  targetPatternExplanation,
} from "../../lib/list-command.js";
import { jsonTransformListResult, type ListJson } from "../../lib/org-list.js";
import { withProgress } from "../../lib/polling.js";
import {
  type OrgOptionalTarget,
  orgOptionalTarget,
} from "../../lib/target-positional.js";
import {
  PERIOD_BRIEF,
  appendPeriodHint,
  parsePeriod,
  serializeTimeRange,
  type TimeRange,
  timeRangeToApiParams,
} from "../../lib/time-range.js";
import { shellQuote } from "../../lib/utils.js";
import { TimeseriesAnnotationSchema } from "../../generated/output-schemas/timeseries-annotation.js";
import type { TimeseriesAnnotation } from "../../output-schemas/timeseries-annotation.js";

/** Stored scopes the server accepts. */
const SCOPES = [
  "global",
  "spans",
  "logs",
  "tracemetrics",
  "errors",
  "occurrences",
] as const;

/**
 * Labels the list endpoint accepts.
 *
 * No annotationType returns every stored type and releases. `releases`
 * alone returns that category. A stored type skips the release scan.
 */
const ANNOTATION_TYPES = [
  "inbound_filter_change",
  "infrastructure_change",
  "sdk_update",
  "sentry_outage",
  "custom",
  "sdk_config_change_experimental",
  "feature_flag_change",
  "releases",
] as const;

const SEVERITIES = ["low", "medium", "high"] as const;

/** Server `sort` values. Oldest first is the default. */
const SORTS = [
  "timestamp",
  "-timestamp",
  "annotationType",
  "-annotationType",
] as const satisfies readonly TimeseriesAnnotationSort[];

const DEFAULT_SORT: TimeseriesAnnotationSort = "timestamp";

/** Command key for pagination cursor storage. */
const PAGINATION_KEY = "timeseries-annotation-list";

/**
 * Default window. The annotation list rejects a relative period longer than
 * 90 days, and 90 days is the server's own default when `statsPeriod` is
 * omitted.
 */
const DEFAULT_PERIOD = "90d";

type ListFlags = {
  readonly limit: number;
  readonly period: TimeRange;
  readonly environment?: readonly string[];
  readonly scope?: readonly string[];
  readonly "annotation-type"?: readonly string[];
  readonly severity?: readonly string[];
  readonly sort?: TimeseriesAnnotationSort;
  readonly pin?: boolean;
  readonly cursor?: string;
  readonly json: boolean;
  readonly fresh: boolean;
  readonly fields?: string[];
};

/** Reject a flag value outside `values`. Suggestions alone would accept it. */
export function parseChoice(
  values: readonly string[],
  flag: string,
): (input: string) => string {
  const allowed = new Set<string>(values);
  return (input) => {
    if (!allowed.has(input)) {
      throw new ValidationError(
        `Invalid ${flag}: must be one of ${values.join(", ")}`,
        flag,
      );
    }
    return input;
  };
}

function formatScope(org: string, project?: string): string {
  return project ? `${org}/${project}` : `${org}/`;
}

function appendFilterHint(
  parts: string[],
  flag: string,
  values: readonly string[] | undefined,
): void {
  if (!values?.length) {
    return;
  }
  for (const value of values) {
    parts.push(`${flag} ${shellQuote(value)}`);
  }
}

function pageHint(
  direction: "next" | "prev",
  org: string,
  project: string | undefined,
  flags: ListFlags,
): string {
  const parts: string[] = [];
  if (flags.limit !== LIST_DEFAULT_LIMIT) {
    parts.push(`--limit ${flags.limit}`);
  }
  appendPeriodHint(parts, flags.period, DEFAULT_PERIOD);
  appendFilterHint(parts, "--environment", flags.environment);
  appendFilterHint(parts, "--scope", flags.scope);
  appendFilterHint(parts, "--annotation-type", flags["annotation-type"]);
  appendFilterHint(parts, "--severity", flags.severity);
  const sort = flags.sort ?? DEFAULT_SORT;
  if (sort !== DEFAULT_SORT) {
    parts.push(`--sort ${shellQuote(sort)}`);
  }
  if (flags.pin) {
    parts.push("--pin");
  }
  const flagsText = parts.length > 0 ? ` ${parts.join(" ")}` : "";
  return sentry`timeseries-annotation list ${formatScope(org, project)} -c ${direction}${flagsText}`;
}

/** Keys the list JSON leaves out. `jsonExclude` does not run alongside `jsonTransform`. */
const RARITY_KEYS = ["rarityScore", "rarityWindowDays"] as const;

function withoutRarity(row: TimeseriesAnnotation): TimeseriesAnnotation {
  const copy = { ...row };
  for (const key of RARITY_KEYS) {
    delete copy[key];
  }
  return copy;
}

function jsonTransformAnnotations(
  result: TimeseriesAnnotationListResult,
  fields?: string[],
): ListJson<TimeseriesAnnotation> {
  return jsonTransformListResult(
    {
      items: result.annotations.map(withoutRarity),
      hasMore: result.hasMore,
      hasPrev: result.hasPrev,
      nextCursor: result.nextCursor,
    },
    fields,
  );
}

export const listCommand = buildListCommand("timeseries-annotation", {
  docs: {
    brief: "List external events overlapping a time window.",
    fullDescription:
      "An annotation marks a point in time when an external event could change the shape of your data. It can also be a range. It is drawn on a chart and returned by the API so a person or an agent can see what might explain a move in the data.\n\n" +
      "An external event is not a telemetry event. A deploy, a release, a feature flag flip, an inbound filter change, an infrastructure change, an SDK update, or an outage.\n\n" +
      "List the ones overlapping a time window. This command does not create, update, or delete them. The list is oldest first. --sort is timestamp, -timestamp, annotationType, or -annotationType. --pin leads with pinned rows.\n\n" +
      `${targetPatternExplanation("Cursor pagination (--cursor) requires the <org>/ form.")}\n\n` +
      "Omit --annotation-type to list every kind. Name a kind, such as inbound_filter_change, to list that kind only.\n\n" +
      "Alias: `sentry timeseries-annotations` → `sentry timeseries-annotation list`",
    examples: [
      {
        description: "List annotations for the detected organization",
        run: "timeseries-annotation list",
      },
      {
        description: "List annotations in one organization",
        run: "timeseries-annotation list my-org/",
      },
      {
        description: "Limit the list to one project and environment",
        run: "timeseries-annotation list my-org/my-project --environment prod",
      },
      {
        description:
          "Inbound filter changes at high severity over the last 14 days",
        run: "timeseries-annotation list my-org/ --annotation-type inbound_filter_change --severity high --period 14d",
      },
      {
        description: "Output as JSON",
        run: "timeseries-annotation list --json",
      },
    ],
  },
  output: {
    human: formatTimeseriesAnnotationList,
    jsonTransform: jsonTransformAnnotations,
    schema: listOrArrayOf(TimeseriesAnnotationSchema),
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/project",
          brief: ORG_ALL_TARGET_BRIEF,
          parse: orgOptionalTarget,
          optional: true,
        },
      ],
    },
    flags: {
      limit: buildListLimitFlag("annotations"),
      period: {
        kind: "parsed",
        parse: parsePeriod,
        brief: PERIOD_BRIEF,
        default: DEFAULT_PERIOD,
      },
      environment: {
        kind: "parsed",
        parse: parseEnvironment,
        brief: "Environment name. Repeat to combine.",
        variadic: true,
        optional: true,
      },
      scope: {
        kind: "parsed",
        parse: choiceParser(SCOPES, parseChoice(SCOPES, "scope")),
        brief:
          "global applies to every timeline. A dataset scope applies to that dataset's charts: spans, logs, tracemetrics, errors, or occurrences. Repeat to combine.",
        variadic: true,
        optional: true,
      },
      "annotation-type": {
        kind: "parsed",
        parse: choiceParser(
          ANNOTATION_TYPES,
          parseChoice(ANNOTATION_TYPES, "annotation-type"),
        ),
        brief:
          "Kind of external event, such as inbound_filter_change. A closed set, plus custom. Repeat to combine. Omit to list every kind.",
        variadic: true,
        optional: true,
      },
      severity: {
        kind: "parsed",
        parse: choiceParser(SEVERITIES, parseChoice(SEVERITIES, "severity")),
        brief: "low, medium, or high. Repeat to combine.",
        variadic: true,
        optional: true,
      },
      sort: {
        kind: "parsed",
        parse: choiceParser(SORTS, parseChoice(SORTS, "sort")),
        brief:
          "timestamp (default, oldest first), -timestamp, annotationType, or -annotationType.",
        default: DEFAULT_SORT,
      },
      pin: {
        kind: "boolean",
        brief:
          "Lead with pinned rows. Without this, pinned does not change order.",
        optional: true,
      },
    },
    aliases: {
      ...PERIOD_ALIASES,
      n: "limit",
      s: "sort",
    },
  },
  async *func(
    this: SentryContext,
    flags: ListFlags,
    target: OrgOptionalTarget,
  ) {
    const resolved = await target.resolved;
    const contextKey = buildPaginationContextKey(
      "timeseries-annotation",
      formatScope(resolved.org, resolved.project),
      {
        period: serializeTimeRange(flags.period),
        environment: flags.environment?.join(","),
        annotationScope: flags.scope?.join(","),
        annotationType: flags["annotation-type"]?.join(","),
        severity: flags.severity?.join(","),
        sort: flags.sort ?? DEFAULT_SORT,
        pin: flags.pin ? "pinned" : "",
        limit: String(flags.limit),
      },
    );
    const { cursor, direction } = resolveCursor(
      flags.cursor,
      PAGINATION_KEY,
      contextKey,
    );

    const page = await withProgress(
      {
        message: `Fetching annotations (up to ${flags.limit})...`,
        json: flags.json,
      },
      () =>
        listTimeseriesAnnotations(resolved.org, {
          limit: flags.limit,
          cursor,
          project: resolved.project,
          environment: flags.environment,
          scope: flags.scope,
          annotationType: flags["annotation-type"],
          severity: flags.severity,
          ...(flags.sort && flags.sort !== DEFAULT_SORT
            ? { sort: flags.sort }
            : {}),
          ...(flags.pin ? { pin: true } : {}),
          ...timeRangeToApiParams(flags.period),
        }),
    );

    advancePaginationState(
      PAGINATION_KEY,
      contextKey,
      direction,
      page.nextCursor,
    );
    const hasPrev = hasPreviousPage(PAGINATION_KEY, contextKey);
    const hasMore = Boolean(page.nextCursor);
    const nav = paginationHint({
      hasPrev,
      hasMore,
      prevHint: pageHint("prev", resolved.org, resolved.project, flags),
      nextHint: pageHint("next", resolved.org, resolved.project, flags),
    });

    let hint: string | undefined;
    if (page.data.length > 0) {
      const count = `Showing ${page.data.length} annotation${page.data.length === 1 ? "" : "s"}.`;
      hint = nav ? `${count} ${nav}` : count;
    } else if (nav) {
      hint = nav;
    }

    yield new CommandOutput({
      annotations: page.data,
      hasMore,
      hasPrev,
      nextCursor: page.nextCursor,
      org: resolved.org,
      project: resolved.project,
    });
    return { hint };
  },
});
