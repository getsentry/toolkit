---
name: sentry-cli-span
version: 4.10.0-dev.0
description: List and view spans in projects or traces
requires:
  bins: ["sentry"]
  auth: true
---

# Span Commands

List and view spans in projects or traces

### `sentry span list [[<org>/<project>/]<trace-id>]`

List spans in a project or trace

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[[<org>/<project>/]<trace-id>]` | [&lt;org&gt;/&lt;project&gt;] or [&lt;org&gt;/&lt;project&gt;/]&lt;trace-id&gt; |

**Flags:**
- `-n, --limit <value> - Number of spans (<=1000) - (default: "25")`
- `-q, --query <value> - Filter spans (e.g., "op:db", "project:backend", "project:[cli,api]")`
- `-s, --sort <value> - Sort order: date, duration - (default: "date")`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "7d")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `span_id` | string | Span ID |
| `trace_id` | string | Trace ID |
| `parent_span_id` | string \| null | Parent span ID |
| `op` | string | Span operation (e.g. http.client, db) |
| `description` | string \| null | Span description |
| `duration_ms` | number | Duration (ms) |
| `start_timestamp` | number | Start time (Unix seconds) |
| `project_slug` | string | Project slug |
| `transaction` | string | Transaction name |

**Examples:**

```bash
# List recent spans in the current project
sentry span list

# Find all DB spans
sentry span list -q "op:db"

# Slow spans in the last 24 hours
sentry span list -q "duration:>100ms" --period 24h

# Sort by slowest first
sentry span list --sort duration

# List spans within a specific trace
sentry span list abc123def456abc123def456abc12345

# Show only spans from one project within a trace
sentry span list my-org/cli-server/abc123def456abc123def456abc12345

# Filter a trace's spans to several projects
sentry span list abc123def456abc123def456abc12345 -q "project:[cli-server,api]"

# Fetch the next page
sentry span list -c next

# List spans in an explicit project
sentry span list my-org/cli-server

# Find a project across organizations, then list a trace
sentry span list cli-server abc123def456abc123def456abc12345

# Fetch the next page of a trace
sentry span list abc123def456abc123def456abc12345 -c next

# List DB spans from the Sentry Local session 'web', with no login
sentry span list @local/web -q "op:db"
```

### `sentry span view [<org>/<project>/]<trace-id> <span-id...>`

View details of specific spans

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<trace-id> <span-id...>` | [&lt;org&gt;/&lt;project&gt;/]&lt;trace-id&gt; &lt;span-id&gt; [&lt;span-id&gt;...] - Trace ID and one or more span IDs |

**Flags:**
- `--spans <value> - Span tree depth limit (number, "all" for unlimited, "no" to disable) - (default: "3")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `span_id` | string | Span ID |
| `parent_span_id` | string \| null | Parent span ID |
| `trace_id` | string | Trace ID |
| `op` | string | Span operation |
| `description` | string \| null | Span description |
| `start_timestamp` | number | Start time (Unix seconds) |
| `end_timestamp` | number | End time (Unix seconds) |
| `duration` | number | Duration (ms) |
| `project_slug` | string | Project slug |
| `transaction` | string | Transaction name |
| `depth` | number | Depth in the span tree |
| `ancestors` | array | Ancestor spans, root first: span_id, op, description |
| `ancestors[].span_id` | string |  |
| `ancestors[].op` | string |  |
| `ancestors[].description` | string \| null |  |
| `children` | array | Direct children: span_id, op, description |
| `children[].span_id` | string |  |
| `children[].op` | string |  |
| `children[].description` | string \| null |  |
| `data` | object | The span's attributes, when fetched |

**Examples:**

```bash
# View a single span
sentry span view abc123def456abc123def456abc12345 a1b2c3d4e5f67890

# View multiple spans at once
sentry span view abc123def456abc123def456abc12345 a1b2c3d4e5f67890 b2c3d4e5f6789012

# Specify the organization and project explicitly
sentry span view my-org/backend/abc123def456abc123def456abc12345 a1b2c3d4e5f67890

# View a span that Sentry Local captured, with no login
sentry span view @local/abc123def456abc123def456abc12345 a1b2c3d4e5f67890
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
