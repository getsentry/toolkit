---
name: sentry-cli-log
version: 4.10.0-dev.0
description: View, stream, and query Sentry logs
requires:
  bins: ["sentry"]
  auth: true
---

# Log Commands

View, stream, and query Sentry logs

### `sentry log list [<target>]`

List logs from a project

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | [&lt;org&gt;/[&lt;project&gt;/]]&lt;trace-id&gt;, &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; |

**Flags:**
- `-n, --limit <value> - Number of log entries (1-1000) - (default: "100")`
- `-q, --query <value> - Filter query (e.g., "severity:error", "project:backend", "project:[a,b]")`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01"`
- `-s, --sort <value> - Sort order: "newest" (default) or "oldest" - (default: "newest")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `sentry.item_id` | string | Unique log entry ID |
| `timestamp` | string | Log timestamp (ISO 8601) |
| `timestamp_precise` | number | Nanosecond-precision timestamp |
| `message` | string \| null | Log message |
| `severity` | string \| null | Severity level (error, warning, info, debug) |
| `trace` | string \| null | Trace ID for correlation |

**Examples:**

```bash
# List the last 100 logs
sentry log list

# Show only error logs
sentry log list -q 'severity:error'

# Filter by message content
sentry log list -q 'database'

# Match a regular expression (key://pattern//)
sentry log list -q 'message://^Timeout after \d+ms//'

# Show the last 50 logs
sentry log list --limit 50

# List logs for a trace
sentry log list abc123def456abc123def456abc12345

# Filter JSON output with jq
sentry log list --json | jq '.data[] | select(.severity == "error")'

# Filter by trace in an explicit organization
sentry log list my-org/abc123def456abc123def456abc12345

# List error logs from the Sentry Local session 'web', with no login
sentry log list @local/web -q 'severity:error'
```

### `sentry log tail [<target>]`

Stream new logs from a project or trace

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | [&lt;org&gt;/[&lt;project&gt;/]]&lt;trace-id&gt;, &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; |

**Flags:**
- `-n, --limit <value> - Max log entries per poll (1-1000) - (default: "100")`
- `-q, --query <value> - Filter query (e.g., "severity:error", "project:backend", "project:[a,b]")`
- `-i, --interval <value> - Poll interval in seconds - (default: "2")`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `sentry.item_id` | string | Unique log entry ID |
| `timestamp` | string | Log timestamp (ISO 8601) |
| `timestamp_precise` | number | Nanosecond-precision timestamp |
| `message` | string \| null | Log message |
| `severity` | string \| null | Severity level (error, warning, info, debug) |
| `trace` | string \| null | Trace ID for correlation |

**Examples:**

```bash
# Stream logs (2-second poll interval)
sentry log tail

# Poll every 5 seconds
sentry log tail --interval 5

# Stream error logs from a specific project
sentry log tail my-org/backend -q 'severity:error'

# Stream the logs of a trace
sentry log tail abc123def456abc123def456abc12345

# Stream the logs of the Sentry Local session 'web', with no login
sentry log tail @local/web

# Stream JSONL for another tool
sentry log tail --json | jq 'select(.severity == "error")'
```

### `sentry log view [<org>/<project>] <log-id...>`

View details of one or more log entries

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <log-id...>` | [&lt;org&gt;/&lt;project&gt;] &lt;log-id&gt; [&lt;log-id&gt;...] - Target (optional) and one or more log IDs |

**Flags:**
- `-w, --web - Open in browser`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `sentry.item_id` | string | Unique log entry ID |
| `timestamp` | string | Log timestamp (ISO 8601) |
| `timestamp_precise` | number | Nanosecond-precision timestamp |
| `message` | string \| null | Log message |
| `severity` | string \| null | Severity level (error, warning, info, debug) |
| `trace` | string \| null | Trace ID |
| `project` | string \| null | Project slug |
| `environment` | string \| null | Environment |
| `release` | string \| null | Release version |
| `sdk.name` | string \| null | SDK name |
| `sdk.version` | string \| null | SDK version |
| `span_id` | string \| null | Span ID |
| `code.function` | string \| null | Function that emitted the log |
| `code.file.path` | string \| null | File that emitted the log |
| `code.line.number` | string \| null | Line that emitted the log |
| `sentry.otel.kind` | string \| null | OpenTelemetry span kind |
| `sentry.otel.status_code` | string \| null | OpenTelemetry status code |
| `sentry.otel.instrumentation_scope.name` | string \| null | OpenTelemetry instrumentation scope |

**Examples:**

```bash
# View a log entry
sentry log view 968c763c740cfda8b6728f27fb9e9b01

# Specify the project explicitly
sentry log view my-org/backend 968c763c740cfda8b6728f27fb9e9b01

# Open in the browser
sentry log view 968c763c740cfda8b6728f27fb9e9b01 -w

# Find a project across organizations
sentry log view backend 968c763c740cfda8b6728f27fb9e9b01

# View a log entry that Sentry Local captured, with no login
sentry log view @local/968c763c740cfda8b6728f27fb9e9b01
```

### `sentry log explore [<target>]`

Query aggregate log data

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-F, --field <value>... - API field or aggregate (repeatable). E.g., title, "count()", "p50(span.duration)"`
- `-q, --query <value> - Search query (Sentry search syntax)`
- `-s, --sort <value> - Sort field (prefix with - for desc, e.g., "-count()")`
- `-e, --environment <value>... - Environment filter (repeatable, comma-separated)`
- `-n, --limit <value> - Number of table rows (1-1000, default: 25), or of groups in a grouped time series (1-10, default: 9)`
- `-b, --time-series <value> - Query time series (default: auto; optional bucket duration, e.g., 15m)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "24h")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**Examples:**

```bash
# Log severity counts in the last hour
sentry log explore my-org/cli -F severity -F "count()" --period 1h

# Error logs in 15-minute buckets over the last 6 hours
sentry log explore my-org/cli -F "count()" -q severity:error --time-series 15m --period 6h
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
