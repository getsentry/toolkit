---
name: sentry-cli-metric
version: 4.9.0-dev.0
description: Query Sentry metrics
requires:
  bins: ["sentry"]
  auth: true
---

# Metric Commands

Query Sentry metrics

### `sentry metric explore <org/project/metric...>`

Query aggregate metric data

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/project/metric...>` | [&lt;org&gt;/[&lt;project&gt;/]]&lt;metric&gt;, or &lt;target&gt; &lt;metric&gt; |

**Flags:**
- `-F, --field <value>... - API field or aggregate (repeatable). E.g., title, "count()", "p50(span.duration)"`
- `--agg <value> - Aggregation of the metric (sum, avg, count, p50, p95, etc.) - (default: "sum")`
- `-q, --query <value> - Search query (Sentry search syntax)`
- `-s, --sort <value> - Sort field (prefix with - for desc, e.g., "-count()")`
- `-e, --environment <value>... - Environment filter (repeatable, comma-separated)`
- `-n, --limit <value> - Number of table rows (1-1000, default: 25); the chart shows up to 10 groups (default: 9)`
- `-b, --time-series <value> - Chart bucket size (default: auto, e.g., 15m)`
- `--span-query <value>... - Only results from traces with a span matching this query (repeatable)`
- `--log-query <value>... - Only results from traces with a log matching this query (repeatable)`
- `--metric-query <value>... - Only results from traces with a metric sample matching this query (repeatable)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "24h")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**Examples:**

```bash
# Sum a custom metric (e.g., LLM token usage) across an organization
sentry metric explore my-org/llm.token_usage --period 7d

# Break a metric down by a tag column
sentry metric explore my-org/seer/llm.token_usage -F gen_ai.request.model --period 7d

# Use a different metric aggregation (default is sum)
sentry metric explore my-org/cache.hit_rate --agg avg

# A metric over time using its discovered type and unit
sentry metric explore my-org/cli/cache.hit_rate --agg avg -b -t 1h

# A metric whose name has no dot, after the target
sentry metric explore my-org/ button_click --period 24h

# Use the raw tracemetrics format
sentry metric explore my-org/ -F "sum(value,llm.token_usage,distribution,none)" --period 7d

# Count a metric only for a matching release
sentry metric explore my-org/ -F 'count_if(`release:example`,value,request_duration,distribution,none)'
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
