---
name: sentry-cli-explore
version: 4.10.0-dev.0
description: Query aggregate event data (Explore)
requires:
  bins: ["sentry"]
  auth: true
---

# Explore Commands

Query aggregate event data (Explore)

### `sentry explore [<target>]`

Query aggregate event data (Explore)

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-F, --field <value>... - API field or aggregate (repeatable). E.g., title, "count()", "p50(span.duration)"`
- `-m, --metric <value> - Metric to query: name or agg(name), e.g. p95(llm.token_usage); sums by default`
- `-d, --dataset <value> - Dataset to query (errors, spans, metrics, logs, replays; transaction(s) routes to spans) - (default: "errors")`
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
# Top errors in the last 24 hours, scoped to a project
sentry explore my-org/cli

# All projects in an organization
sentry explore my-org/

# Bare project slug (searches across organizations)
sentry explore cli

# Auto-detect the project from DSN/config
sentry explore

# Errors with user impact for a specific UTC window
sentry explore my-org/cli -F title -F "count()" -F "count_unique(user)" --period "2024-01-15T00:00:00Z..2024-01-16T00:00:00Z"

# Filter by error type (combined with the project filter)
sentry explore my-org/cli -F title -F "count()" -q "error.type:TypeError" --period 1h

# Combine span filters while keeping the project scope
sentry explore my-org/cli --dataset spans -F "count()" -q "span.op:http.client OR span.status:internal_error"

# Count a metric only for a matching release
sentry explore my-org/ --dataset metrics -F 'count_if(`release:example`,value,request_duration,distribution,none)'

# Span operation latency
sentry explore my-org/cli -F span.op -F "p50(span.duration)" -F "p95(span.duration)" --dataset spans --period 1h

# Top spans by count
sentry explore my-org/cli -F span.op -F "count()" --dataset spans --sort "-count()"

# Most used agent tools, with their failure rates
sentry explore my-org/my-agent --dataset spans -F gen_ai.tool.name -F "count()" -F "failure_rate()" -q "gen_ai.operation.type:tool" --sort "-count()" --period 7d

# Agent tools ranked by failed calls, not failure rate
sentry explore my-org/my-agent --dataset spans -F gen_ai.tool.name -F "count()" -F "failure_rate()" -F "equation|failure_rate() * count()" -q "gen_ai.operation.type:tool" --sort "-equation|failure_rate() * count()" --period 7d

# Agent model calls, tokens, and cost in USD by model
sentry explore my-org/my-agent --dataset spans -F gen_ai.request.model -F "count()" -F "sum(gen_ai.usage.total_tokens)" -F "sum(gen_ai.cost.total_tokens)" -q "gen_ai.operation.type:ai_client" --sort "-sum(gen_ai.cost.total_tokens)" --period 7d

# Agent runs, conversations, p95 latency, and failure rate by agent
sentry explore my-org/my-agent --dataset spans -F gen_ai.agent.name -F "count()" -F "count_unique(gen_ai.conversation.id)" -F "p95(span.duration)" -F "failure_rate()" -q "gen_ai.operation.type:agent" --sort "-count()" --period 7d

# Daily calls to one agent tool
sentry explore my-org/my-agent --dataset spans -F "count()" -q "gen_ai.operation.type:tool gen_ai.tool.name:search_issues" --time-series 1d --period 7d

# Hourly errors for the 9 releases with the most errors
sentry explore my-org/cli -F release -F "count()" --time-series 1h --period 24h

# p95 latency over time for the 3 slowest span operations
sentry explore my-org/cli --dataset spans -F span.op -F "p95(span.duration)" --sort "-p95(span.duration)" -n 3 --time-series

# Error counts in 15-minute buckets over the last hour
sentry explore my-org/cli --time-series 15m --period 1h

# Latency over time with automatic bucket duration, as JSON
sentry explore my-org/cli --dataset spans -F "p95(span.duration)" --time-series --period 24h --json

# List the metrics to pick from
sentry explore my-org/ --dataset metrics --period 7d

# A metric over time using its discovered type and unit
sentry explore my-org/cli --dataset metrics -m 'avg(cache.hit_rate)' -b -t 1h

# Sum a custom metric (e.g., LLM token usage) across an organization
sentry explore my-org/ -m llm.token_usage --dataset metrics --period 7d

# Break a metric down by a tag column
sentry explore my-org/seer -F gen_ai.request.model -m llm.token_usage --dataset metrics --period 7d

# Use a different metric aggregation (default is sum)
sentry explore my-org/ -m 'avg(cache.hit_rate)' --dataset metrics

# Use the raw tracemetrics format
sentry explore my-org/ -F "sum(value,llm.token_usage,distribution,none)" --dataset metrics --period 7d

# Filter replays by activity level
sentry explore my-org/cli --dataset replays -F activity -F duration -F count_errors --period 7d

# Log severity counts in the last hour
sentry explore my-org/cli -F severity -F "count()" --dataset logs --period 1h

# Pipe JSON to jq
sentry explore my-org/cli -F title -F "count()" --json | jq '.data[:5]'

# List errors that Sentry Local captured, with no login
sentry explore @local/web -F id -F title -F timestamp
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
