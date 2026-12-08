---
name: sentry-cli-timeseries-annotation
version: 4.8.0-dev.0
description: External events that could change the shape of your data
requires:
  bins: ["sentry"]
  auth: true
---

# Timeseries-annotation Commands

External events that could change the shape of your data

### `sentry timeseries-annotation list [<org/project>]`

List external events overlapping a time window.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-n, --limit <value> - Maximum number of annotations to list - (default: "25")`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "90d")`
- `--environment <value>... - Environment name. Repeat to combine.`
- `--scope <value>... - global applies to every timeline. A dataset scope applies to that dataset's charts: spans, logs, tracemetrics, errors, or occurrences. Repeat to combine.`
- `--annotation-type <value>... - Kind of external event, such as inbound_filter_change. A closed set, plus custom. Repeat to combine. Omit to list every kind.`
- `--severity <value>... - low, medium, or high. Repeat to combine.`
- `-s, --sort <value> - timestamp (default, oldest first), -timestamp, annotationType, or -annotationType. - (default: "timestamp")`
- `--pin - Lead with pinned rows. Without this, pinned does not change order.`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Id of this annotation |
| `organizationId` | string | Organization id |
| `projectId` | string \| null | Project id. Empty when the annotation applies to the whole organization. |
| `environmentId` | string \| null | Environment id |
| `startTimestamp` | string | When the external event happened, or when a range starts (ISO 8601) |
| `endTimestamp` | string \| null | When a range is resolved (ISO 8601). Empty for a point, and while a range is still open. |
| `intervalType` | string | point is one moment. range is a stretch of time. |
| `annotationType` | string | Kind of external event. A closed set, plus custom. |
| `scope` | string | global applies to every timeline. A dataset scope applies to that dataset's charts: spans, logs, tracemetrics, errors, or occurrences. |
| `severity` | string | low, medium, or high |
| `pinned` | boolean | Whether the chart keeps this annotation drawn |
| `title` | string | Short label |
| `description` | string | The external event, in text |
| `tags` | object \| null | Extra metadata for this annotation |
| `createdBy` | object \| null | Who recorded it |
| `createdByLabel` | string \| null | Label for a recorder that is not a user |
| `dateAdded` | string | When the row was recorded (ISO 8601) |
| `dateUpdated` | string \| null | When the row was last changed (ISO 8601) |

**Examples:**

```bash
# List annotations for the detected organization
sentry timeseries-annotation list

# List annotations in one organization
sentry timeseries-annotation list my-org/

# Limit the list to one project and environment
sentry timeseries-annotation list my-org/my-project --environment prod

# Inbound filter changes at high severity over the last 14 days
sentry timeseries-annotation list my-org/ --annotation-type inbound_filter_change --severity high --period 14d

# Output as JSON
sentry timeseries-annotation list --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
