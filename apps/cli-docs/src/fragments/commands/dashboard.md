

## Dashboard references

Numeric IDs accept `org/ID` and `org/project/ID` in `view`, `revisions`,
`restore`, and the widget commands. Dashboards belong to the organization;
the optional project segment does not filter the dashboard.

Titles containing `/` are still supported. If a title looks like a qualified
numeric ID, pass the organization separately to select it by title:
`sentry dashboard view my-org/ "incidents/2026"`.

Use `sentry dashboard revisions` to find a revision number before running
`sentry dashboard restore`.

## Saved transformations

Widget add, edit, and delete commands retain saved transformations on untouched
widgets. Title, layout, and filter edits preserve transformation order and
aggregate positions, including separate transformation lists for duplicate
aggregates.
Query flags edit the first query and retain the remaining queries.

`dashboard view` and `dashboard widget edit` list each query's saved
transformations by aggregate position, in the order Sentry applies them. JSON
output keeps the saved `transformations` map, keyed by zero-based aggregate
position. Explicitly saved empty transformation lists appear as `none`.
Servers that omit transformation settings show an unavailable notice for each
query. Widgets whose queries report no saved transformations show no extra output.

## Annotations

`dashboard view` fetches the annotations that overlap the dashboard's period. An
annotation is an external event, not telemetry, that could change how much data
Sentry receives, such as a release, an outage, or a feature flag change. It
records that the event happened, not that it caused a change. They are scoped to the dashboard's environment filter, the
datasets the widgets chart, and the global scope that applies to every chart.
Pass `--no-annotations` to skip them.

With terminal graphics, each time-series widget marks an annotation as a dashed
vertical line at the bucket it starts in, numbered at the top. Categorical bars
and heatmaps are not marked. A key under the dashboard lists each number's
time, type, and title; character-cell dashboards show the same key. The CLI
fetches the newest 100 and says when older ones are left out.

JSON output adds `annotations` (`startTimestamp`, `annotationType`, `title`,
`description`, oldest first) and `annotationsTruncated`. Organizations without
the annotations feature, and Sentry versions without the endpoint, get the
dashboard with no annotations and neither field.

## Query Shorthand

The `--query` flag supports shorthand for aggregate functions:

| Input | Expands to |
|-------|-----------|
| `count` | `count()` |
| `p95:span.duration` | `p95(span.duration)` |
| `avg:span.duration` | `avg(span.duration)` |
| `count()` | `count()` (passthrough) |

## Sort Shorthand

| Input | Meaning |
|-------|---------|
| `count` | Sort by `count()` ascending |
| `-count` | Sort by `count()` descending |
