---
title: Explore Queries
description: Query aggregate errors, spans, logs, metrics, and replays as tables and charts
---

Each dataset of Sentry's Explore page has its own command:

| Command | Queries |
|---------|---------|
| [`sentry event explore`](/commands/event/) | Error events |
| [`sentry span explore`](/commands/span/) | Spans and transactions, for performance analysis |
| [`sentry log explore`](/commands/log/) | Structured log entries |
| [`sentry metric explore`](/commands/metric/) | Custom and built-in metrics |
| [`sentry replay explore`](/commands/replay/) | Session replay recordings, by field |

They share their flags: `--field` (`-F`) picks columns and aggregates,
`--query` (`-q`) filters, `--sort` (`-s`) and `--limit` (`-n`) rank and cut the
rows, and `--period` (`-t`) sets the time range.

Like the Explore page, a query with an aggregate, such as `count()` or
`p95(span.duration)`, shows a chart above its table. A query without one shows
a table of samples, such as `-F span.op -F span.duration`. Replays are always a table.

```bash
sentry span explore my-org/cli -F span.op -F "p95(span.duration)" --sort "-p95(span.duration)"
```

To query transactions, use `sentry span explore` with `-q is_transaction:true`.

`sentry explore --dataset <dataset>` still works: it runs the matching command and
prints a warning that names it.

## Charts

An aggregate query's chart shows each aggregate over time. The target, `--query`,
`--environment`, and `--period` apply to the chart and the table alike, and so do
the default fields (`title` and `count()` for errors), so `sentry event explore`
shows the top errors and how they trend. Repeat `--field` to chart more than one
aggregate.

The chart picks its bucket size from `--period`. Pass a duration, such as
`--time-series 15m` or `-b 15m`, to set it; `--time-series` (`-b`) with no value
or `auto` keeps the automatic size. When omitting the value, place an explicit
target before the flag. Each invocation returns a snapshot and exits; it does not
follow live data. `--time-series` without an aggregate is an error.

A non-aggregate `--field` splits each aggregate into one series per top group,
such as `-F release -F "count()"`. The chart shows the top 9 groups, as the
Explore page does, or fewer with a smaller `--limit` (`-n`), and at most 10.
The groups rank by the table's sort, `--sort` or the first aggregate descending,
so they match the first rows of the table. Each aggregate also gets an "Other"
series for the events outside the top groups. `--cursor` pages the table; the
chart covers the whole query on every page.

The table and the chart are two requests that run in parallel, as on the
Explore page. If either fails, the command fails. A `--period` shorter than 15
seconds is too short for a chart, so the command returns only the table, as for
a sample query; with `--time-series`, it fails instead.

JSON output for an aggregate query is `{ "table": …, "timeSeries": … }`. `table`
is the same envelope a sample query returns: `data`, `meta`, `hasMore`,
`hasPrev`, `nextCursor`, and `dataset`. `timeSeries` holds the chart's
`timeSeries`, `meta`, and `dataset`. Each series retains its bucket timestamps,
values, and available sampling or completeness metadata. A grouped series names
its group in `groupBy`, with `meta.order` and `meta.isOther`. Null values remain
null, and incomplete buckets remain marked as incomplete; recent buckets may
still be waiting for ingestion or for the interval to end. `--fields` picks the
table's columns; the chart's buckets stay whole.

In terminals with Kitty or Sixel graphics support, each numeric series gets
its own chart with a value axis, UTC time labels, and a colored aggregate legend,
using the same presentation as dashboard charts. Null and incomplete buckets leave
gaps; a table below the chart retains their timestamps, original values, and
completeness reasons. Complete buckets have at least a baseline tick, including
zero values. The interval and sampling or scan warnings appear in a compact
caption below each chart. The full aggregate expression is included there when
the legend abbreviates it. Ingestion details follow the results. All times are UTC;
the query range in the header is distinct from the bucket-start labels on the axes.

Other terminals use tables, as do series with strings, negative values, irregular
bucket spacing, too many buckets to draw individually, or too little room for
readable axes. The CLI never averages buckets to fit an Explore chart. Use
`SENTRY_NO_GRAPHICS=1` or the graphics default setting to keep table output.
Graphics do not change `--json` or `--fields`.

## Metrics

`sentry metric explore` takes the metric's name after the target, in the same
notation as an ID: `my-org/llm.token_usage`, `my-org/cli/llm.token_usage`, or
`my-org/cli llm.token_usage`. A bare word is the metric name, with the org and
project auto-detected. Only a name with a dot can share an argument with the
target, since no org or project slug has one, so a name such as `button_click`
goes after a separate target: `my-org/ button_click`. The CLI auto-resolves the
metric's type and unit. Put the aggregation around the name, as in `--field`:
`my-org/ 'p95(llm.token_usage)'`. A bare name sums the metric. With no metric
and no `--field` aggregate, the command lists the metrics to pick from.

```bash
sentry metric explore my-org/llm.token_usage --period 7d
sentry metric explore my-org/cli 'avg(cache.hit_rate)' -F release
sentry metric explore my-org/ --period 7d   # list the metrics to pick from
```

You can also use the raw tracemetrics format in `--field`, with a plain target:
`aggregation(value,metric_name,metric_type,unit)`.

## Cross event queries

`sentry span explore` takes `--cross-query`, like the cross event queries on the
Explore Traces page. It keeps only the results whose trace also has a span,
log, or metric matching a query in Sentry search syntax, given as
`<dataset>:<query>` with `spans`, `logs`, or `metrics` before the first colon:
`--cross-query logs:severity:error`. The flag is repeatable, and a trace must
match every one. It filters the table and the chart, and aggregate conditions
such as `count():>10` don't work in it. The other commands don't take it, since
the Explore page has cross event queries only for spans.

```bash
# Slow endpoints whose traces also logged an error
sentry span explore my-org/cli -F transaction -F "p95(span.duration)" -q is_transaction:true --cross-query logs:severity:error

# Database spans from traces with a failed checkout metric
sentry span explore my-org/cli -F span.description -F "count()" -q span.op:db --cross-query "metrics:metric.name:checkout.failed"
```

## Rejected expressions

Aggregate support depends on the dataset. When Sentry rejects a known
expression supplied through `--field` or `--sort`, the CLI preserves the backend
detail and explains how to correct that expression. It does not rewrite or rerun
the query.

Use `count()` to count spans. For the earliest or latest log time, use
`min(timestamp_precise)` or `max(timestamp_precise)`; their results are Unix
timestamps in nanoseconds, rather than formatted timestamps. A function accepted
by one dataset may be unsupported by another.

## Target Patterns

| Target | Behavior |
|--------|----------|
| `<org>/<project>` | Scopes the query to that project |
| `<org>/` | All projects in org (no project filter) |
| `<project>` | Searches for project across all accessible orgs |
| (omitted) | Auto-detect from DSN/config |

## Sentry Local

`@local` as the organization reads errors, spans, and logs that Sentry Local
captured, with no login. It computes no aggregates, so pass a plain `--field`
for each column: see [Query a session](./local/#query-a-session-with-local).
