---
name: sentry-cli-dashboard
version: 4.10.0-dev.0
description: Manage Sentry dashboards
requires:
  bins: ["sentry"]
  auth: true
---

# Dashboard Commands

Manage Sentry dashboards

### `sentry dashboard list [<org>/<project>] [<name-glob>]`

List dashboards

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] [<name-glob>]` | [&lt;org/project&gt;] [&lt;name-glob&gt;] |

**Flags:**
- `-w, --web - Open in browser`
- `-n, --limit <value> - Maximum number of dashboards to list - (default: "25")`
- `-s, --sort <value> - Sort by title (A to Z) or date created (newest first) - (default: "title")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string |  |
| `title` | string |  |
| `dateCreated` | string |  |
| `createdBy` | object |  |
| `widgetDisplay` | array |  |

**Examples:**

```bash
# List dashboards (organization auto-detected)
sentry dashboard list

# List dashboards in an explicit organization
sentry dashboard list my-org/

# Use the organization of an explicit project
sentry dashboard list my-org/my-project

# Filter by title glob
sentry dashboard list 'Backend*'

# Filter within an organization
sentry dashboard list my-org/ '*API*'

# Show the newest dashboards first
sentry dashboard list --sort date

# Fetch the next page
sentry dashboard list -c next

# Fetch the previous page
sentry dashboard list -c prev

# Output JSON with the pagination envelope
sentry dashboard list --json

# Open the dashboard list in the browser
sentry dashboard list -w
```

### `sentry dashboard view [<org>/<project>] <dashboard>`

View a dashboard

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <dashboard>` | [&lt;org/project&gt;] &lt;dashboard-id-or-title&gt; |

**Flags:**
- `-w, --web - Open in browser`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-r, --refresh <value> - Auto-refresh interval in seconds (default: 60, min: 10)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01"`
- `--renderer <value> - Graphics renderer (falls back to auto when unavailable) - (default: "auto")`
- `--no-graphics-cap - Use the terminal-native graphics width (may fall back to ASCII for very large dashboards)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Dashboard ID |
| `title` | string | Dashboard title |
| `period` | string | Time range of the widget data |
| `fetchedAt` | string | When the data was fetched (ISO 8601) |
| `url` | string | Dashboard URL |
| `dateCreated` | string | Creation date (ISO 8601) |
| `environment` | array | Environment filter |
| `projects` | array | Project IDs of the saved filter; [-1] means all projects |
| `filters` | object | Saved filters, applied to the widgets' data |
| `widgets` | array | Widgets with their query results |
| `widgets[].id` | string | Widget ID |
| `widgets[].title` | string | Widget title |
| `widgets[].displayType` | string \| null | Display type |
| `widgets[].widgetType` | string | Dataset |
| `widgets[].description` | string | Markdown content of a text widget |
| `widgets[].layout` | object |  |
| `widgets[].interval` | string | Saved series interval, such as 5m |
| `widgets[].limit` | number \| null | Saved maximum number of series or rows |
| `widgets[].queries` | array |  |
| `widgets[].queries[].id` | string |  |
| `widgets[].queries[].name` | string |  |
| `widgets[].queries[].conditions` | string |  |
| `widgets[].queries[].columns` | array |  |
| `widgets[].queries[].aggregates` | array |  |
| `widgets[].queries[].transformations` | object | Saved transformations in application order, keyed by zero-based aggregate position |
| `widgets[].queries[].fieldAliases` | array |  |
| `widgets[].queries[].orderby` | string |  |
| `widgets[].queries[].fields` | array |  |
| `widgets[].queries[].widgetId` | string |  |
| `widgets[].queries[].dateCreated` | string |  |
| `widgets[].data` | object | Widget query result |
| `droppedData` | array | Datasets of the time-series widgets where Sentry dropped at least 5% of events unintentionally (quota, rate limits, abuse) over the dashboard's projects, environments, and period; omitted when none |
| `droppedData[].dataset` | string | Dataset, as `event analytics --dataset` names it |
| `droppedData[].totalDropped` | number | Events Sentry dropped unintentionally |
| `droppedData[].share` | number | Dropped share of accepted plus dropped, from 0 to 1 |
| `droppedData[].dominantReasons` | array | Up to three drop reasons, highest volume first |

**Examples:**

```bash
# View a dashboard by title
sentry dashboard view 'Frontend Performance'

# View a dashboard by ID
sentry dashboard view 12345

# View by ID in an explicit organization
sentry dashboard view my-org/12345

# Include project context in the same argument
sentry dashboard view my-org/my-project/12345

# Pass the organization separately, e.g. for titles that contain a slash
sentry dashboard view my-org/ "incidents/2026"

# Override the time period
sentry dashboard view 12345 --period 7d

# Render charts with sixel graphics
sentry dashboard view 12345 --renderer sixel

# Auto-refresh every 30 seconds
sentry dashboard view 'Backend Performance' --refresh 30

# Output as JSON
sentry dashboard view 12345 --json

# Open in the browser
sentry dashboard view 12345 -w
```

### `sentry dashboard create [<org>/<project>] <title>`

Create a dashboard

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <title>` | [&lt;org/project&gt;] &lt;title&gt; |

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string |  |
| `title` | string |  |
| `widgets` | array |  |
| `widgets[].id` | string |  |
| `widgets[].title` | string |  |
| `widgets[].displayType` | string \| null |  |
| `widgets[].widgetType` | string |  |
| `widgets[].interval` | string |  |
| `widgets[].queries` | array |  |
| `widgets[].queries[].id` | string |  |
| `widgets[].queries[].name` | string |  |
| `widgets[].queries[].conditions` | string |  |
| `widgets[].queries[].columns` | array |  |
| `widgets[].queries[].aggregates` | array |  |
| `widgets[].queries[].transformations` | object | Saved transformations in application order, keyed by zero-based aggregate position |
| `widgets[].queries[].fieldAliases` | array |  |
| `widgets[].queries[].orderby` | string |  |
| `widgets[].queries[].fields` | array |  |
| `widgets[].queries[].widgetId` | string |  |
| `widgets[].queries[].dateCreated` | string |  |
| `widgets[].layout` | object |  |
| `widgets[].thresholds` | unknown |  |
| `widgets[].limit` | number \| null |  |
| `widgets[].dashboardId` | string |  |
| `widgets[].dateCreated` | string |  |
| `dateCreated` | string |  |
| `createdBy` | object |  |
| `projects` | array |  |
| `environment` | array |  |
| `period` | string \| null |  |
| `filters` | object |  |
| `url` | string | Dashboard URL |

**Examples:**

```bash
# Create a dashboard (organization auto-detected)
sentry dashboard create 'Frontend Performance'

# Create a dashboard in an explicit organization
sentry dashboard create my-org/ 'My Dashboard'

# Use the organization of an explicit project
sentry dashboard create my-org/my-project 'My Dashboard'
```

### `sentry dashboard widget add [<org>/<project>] <dashboard> <title>`

Add a widget to a dashboard

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <dashboard> <title>` | [&lt;org/project&gt;] &lt;dashboard&gt; &lt;title&gt; |

**Flags:**
- `-d, --display <value> - Display type (big_number, line, area, bar, table, stacked_area, top_n, text, categorical_bar, details, wheel, rage_and_dead_clicks, server_tree, agents_traces_table)`
- `--dataset <value> - Widget dataset (default: spans). Accepts canonical names and API synonyms: spans, error-events/errors, tracemetrics/metrics, logs, issue`
- `-q, --query <value>... - Series: an aggregate (count, p95:span.duration), optionally transformed (smooth(count, ema, 7))`
- `-w, --where <value> - Search conditions filter (e.g. is:unresolved)`
- `-g, --group-by <value>... - Group-by column (repeatable)`
- `-s, --sort <value> - Order by (prefix - for desc, e.g. -count)`
- `-n, --limit <value> - Result limit`
- `-x, --col <value> - Grid column position (0-based, 0–5)`
- `-y, --row <value> - Grid row position (0-based)`
- `--width <value> - Widget width in grid columns (1–6)`
- `--height <value> - Widget height in grid rows (min 1)`
- `-l, --layout <value> - Layout mode: sequential (append in order) or dense (fill gaps) - (default: "sequential")`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `dashboard` | object | The saved dashboard |
| `widget` | object | The added or edited widget |
| `url` | string | Dashboard URL |

**Examples:**

```bash
# Chart raw and smoothed counts side by side
sentry dashboard widget add my-org/12345 "Transformed counts" --display line --query count --query 'smooth(fill(count, linear), ema, 7)'

# Add a counter widget
sentry dashboard widget add 'My Dashboard' "Error Count" --display big_number --query count

# Use a dashboard ID in an explicit organization
sentry dashboard widget add my-org/12345 "Error Count" --display big_number --query count

# Line chart with group-by
sentry dashboard widget add 'My Dashboard' "Errors by Browser" --display line --query count --group-by browser.name

# Table with multiple aggregates, sorted descending
sentry dashboard widget add 'My Dashboard' "Top Endpoints" --display table --query count --query p95:span.duration --group-by transaction --sort -count --limit 10

# Bar chart with a search filter
sentry dashboard widget add 'My Dashboard' "Slow Requests" --display bar --query p95:span.duration --where "span.op:http.client" --group-by span.description

# P95 latency KPI
sentry dashboard widget add 'My Dashboard' "P95" --display big_number --query p95:span.duration

# Throughput KPI
sentry dashboard widget add 'My Dashboard' "Throughput" --display big_number --query epm

# Custom metric percentiles from the tracemetrics dataset
sentry dashboard widget add 'My Dashboard' "Latency" --display line --dataset tracemetrics --query "p50(value,completion.duration_ms,distribution,none)" --query "p90(value,completion.duration_ms,distribution,none)"
```

### `sentry dashboard widget edit [<org>/<project>] <dashboard> <widget>`

Edit a widget in a dashboard

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <dashboard> <widget>` | [&lt;org/project&gt;] &lt;dashboard&gt; &lt;widget-index-or-title&gt; |

**Flags:**
- `--new-title <value> - New widget title`
- `-d, --display <value> - Display type (big_number, line, area, bar, table, stacked_area, top_n, text, categorical_bar, details, wheel, rage_and_dead_clicks, server_tree, agents_traces_table)`
- `--dataset <value> - Widget dataset (default: spans). Accepts canonical names and API synonyms: spans, error-events/errors, tracemetrics/metrics, logs, issue`
- `-q, --query <value>... - Series: an aggregate (count, p95:span.duration), optionally transformed (smooth(count, ema, 7)). Replaces the series list`
- `--transform <value>... - Set one series' transformations, e.g. smooth(count, ema, 7); a bare aggregate clears them (repeatable)`
- `-w, --where <value> - Search conditions filter (e.g. is:unresolved)`
- `-g, --group-by <value>... - Group-by column (repeatable)`
- `-s, --sort <value> - Order by (prefix - for desc, e.g. -count)`
- `-n, --limit <value> - Result limit`
- `-x, --col <value> - Grid column position (0-based, 0–5)`
- `-y, --row <value> - Grid row position (0-based)`
- `--width <value> - Widget width in grid columns (1–6)`
- `--height <value> - Widget height in grid rows (min 1)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `dashboard` | object | The saved dashboard |
| `widget` | object | The added or edited widget |
| `url` | string | Dashboard URL |

**Examples:**

```bash
# Smooth one series and clear another's transformations, keeping the rest
sentry dashboard widget edit my-org/12345 --index 0 --transform 'smooth(fill(count, linear), ema, 7)' --transform p95:span.duration

# Change a widget's display type
sentry dashboard widget edit 12345 'Error Rate' --display bar

# Change the query of a widget selected by index
sentry dashboard widget edit 'My Dashboard' 0 --query p95:span.duration

# Rename a widget
sentry dashboard widget edit 12345 'Old Name' --new-title 'New Name'

# Move and resize a widget
sentry dashboard widget edit 12345 0 --col 0 --row 0 --width 6 --height 2
```

### `sentry dashboard widget delete [<org>/<project>] <dashboard> <widget>`

Delete a widget from a dashboard

**Destructive:** This command deletes data or makes changes that can't easily be undone. Use `--dry-run` to preview the changes first. Confirm with the user before running it.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <dashboard> <widget>` | [&lt;org/project&gt;] &lt;dashboard&gt; &lt;widget-index-or-title&gt; |

**Flags:**
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `dryRun` | boolean | True when --dry-run made no change |
| `deleted` | boolean | True when the widget was deleted |
| `widgetTitle` | string | Title of the deleted widget |
| `widgetCount` | number | Dashboard widget count after the delete (before it, with --dry-run) |
| `url` | string | Dashboard URL |

**Examples:**

```bash
# Delete a widget by title
sentry dashboard widget delete 'My Dashboard' 'Error Rate'

# Delete a widget by index
sentry dashboard widget delete 12345 0

# Preview the deletion
sentry dashboard widget delete 12345 0 --dry-run
```

### `sentry dashboard revisions [<org>/<project>] <dashboard>`

List dashboard revisions

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <dashboard>` | [&lt;org/project&gt;] &lt;dashboard-id-or-title&gt; |

**Flags:**
- `-n, --limit <value> - Maximum number of revisions to list - (default: "25")`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string |  |
| `title` | string |  |
| `dateCreated` | string |  |
| `createdBy` | object \| null |  |
| `source` | string |  |

**Examples:**

```bash
# List revisions by dashboard title
sentry dashboard revisions 'Frontend Performance'

# List revisions by dashboard ID
sentry dashboard revisions 12345

# Pass the organization explicitly
sentry dashboard revisions my-org/ 12345

# Fetch the next page
sentry dashboard revisions my-org/ 12345 -c next

# Output as JSON
sentry dashboard revisions my-org/ 12345 --json
```

### `sentry dashboard restore [<org>/<project>] <dashboard> <revision>`

Restore a dashboard revision

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <dashboard> <revision>` | [&lt;org/project&gt;] &lt;dashboard-id-or-title&gt;, then the revision ID |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `dashboard` | object | Restored dashboard |
| `orgSlug` | string | Organization slug |
| `revisionId` | string | Restored revision ID |

**Examples:**

```bash
# Restore by dashboard title and revision number
sentry dashboard restore 'Frontend Performance' 3

# Restore by dashboard ID
sentry dashboard restore 12345 42

# Pass the organization explicitly
sentry dashboard restore my-org/ 12345 42

# Output the restored dashboard as JSON
sentry dashboard restore 12345 42 --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
