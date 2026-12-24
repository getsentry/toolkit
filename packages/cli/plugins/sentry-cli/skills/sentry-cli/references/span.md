---
name: sentry-cli-span
version: 4.10.0-dev.0
description: List, view, and query spans in projects or traces
requires:
  bins: ["sentry"]
  auth: true
---

# Span Commands

List, view, and query spans in projects or traces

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

### `sentry span explore [<target>]`

Query aggregate span data

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-F, --field <value>... - API field or aggregate (repeatable). E.g., title, "count()", "p50(span.duration)"`
- `-q, --query <value> - Search query (Sentry search syntax)`
- `-s, --sort <value> - Sort field (prefix with - for desc, e.g., "-count()")`
- `-e, --environment <value>... - Environment filter (repeatable, comma-separated)`
- `-n, --limit <value> - Number of table rows (1-1000, default: 25); the chart shows up to 10 groups (default: 9)`
- `-b, --time-series <value> - Chart bucket size (default: auto, e.g., 15m)`
- `--cross-query <value>... - Only results from traces that also have a span, log, or metric matching this query: spans:<query>, logs:<query>, or metrics:<query> (repeatable)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "24h")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**Examples:**

```bash
# Span operation latency
sentry span explore my-org/cli -F span.op -F "p50(span.duration)" -F "p95(span.duration)" --period 1h

# Top spans by count
sentry span explore my-org/cli -F span.op -F "count()" --sort "-count()"

# The slowest span samples (no aggregate, so no chart)
sentry span explore my-org/cli -F span.op -F span.description -F span.duration --sort -span.duration -n 10

# Combine span filters while keeping the project scope
sentry span explore my-org/cli -F "count()" -q "span.op:http.client OR span.status:internal_error"

# Transactions by count
sentry span explore my-org/cli -F transaction -F "count()" -q is_transaction:true

# Slow endpoints whose traces also logged an error
sentry span explore my-org/cli -F transaction -F "p95(span.duration)" -q is_transaction:true --cross-query logs:severity:error

# Most used agent tools, with their failure rates
sentry span explore my-org/my-agent -F gen_ai.tool.name -F "count()" -F "failure_rate()" -q "gen_ai.operation.type:tool" --sort "-count()" --period 7d

# Agent tools ranked by failed calls, not failure rate
sentry span explore my-org/my-agent -F gen_ai.tool.name -F "count()" -F "failure_rate()" -F "equation|failure_rate() * count()" -q "gen_ai.operation.type:tool" --sort "-equation|failure_rate() * count()" --period 7d

# Agent model calls, tokens, and cost in USD by model
sentry span explore my-org/my-agent -F gen_ai.request.model -F "count()" -F "sum(gen_ai.usage.total_tokens)" -F "sum(gen_ai.cost.total_tokens)" -q "gen_ai.operation.type:ai_client" --sort "-sum(gen_ai.cost.total_tokens)" --period 7d

# Agent runs, conversations, p95 latency, and failure rate by agent
sentry span explore my-org/my-agent -F gen_ai.agent.name -F "count()" -F "count_unique(gen_ai.conversation.id)" -F "p95(span.duration)" -F "failure_rate()" -q "gen_ai.operation.type:agent" --sort "-count()" --period 7d

# Daily calls to one agent tool
sentry span explore my-org/my-agent -F "count()" -q "gen_ai.operation.type:tool gen_ai.tool.name:search_issues" --time-series 1d --period 7d

# p95 latency over time for the 3 slowest span operations
sentry span explore my-org/cli -F span.op -F "p95(span.duration)" --sort "-p95(span.duration)" -n 3 --time-series

# Latency over time with automatic bucket duration, as JSON
sentry span explore my-org/cli -F "p95(span.duration)" --time-series --period 24h --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
