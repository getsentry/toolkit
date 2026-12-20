---
name: sentry-cli-replay
version: 4.10.0-dev.0
description: Search and inspect Session Replays
requires:
  bins: ["sentry"]
  auth: true
---

# Replay Commands

Search and inspect Session Replays

### `sentry replay list [<org/project>]`

List recent Session Replays

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-n, --limit <value> - Number of replays (1-1000) - (default: "25")`
- `-q, --query <value> - Search query (Sentry replay search syntax)`
- `-e, --environment <value>... - Filter by environment (repeatable, comma-separated)`
- `-s, --sort <value> - Sort by: date, oldest, duration, errors, activity, or a raw replay sort field - (default: "date")`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "7d")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `activity` | number \| null | Replay activity score |
| `browser` | object \| null | Browser metadata |
| `count_dead_clicks` | number \| null | Dead click count |
| `count_errors` | number \| null | Associated error count |
| `count_infos` | number \| null | Info event count |
| `count_rage_clicks` | number \| null | Rage click count |
| `count_segments` | number \| null | Recording segment count |
| `count_urls` | number \| null | Visited URL count |
| `count_warnings` | number \| null | Warning event count |
| `device` | object \| null | Device metadata |
| `dist` | string \| null | Distribution |
| `duration` | number \| null | Replay duration in seconds |
| `environment` | string \| null | Environment |
| `error_ids` | array | Linked error IDs |
| `finished_at` | string \| null | Replay finish timestamp |
| `has_viewed` | boolean \| null | Whether the current user has viewed the replay |
| `id` | string | Replay ID |
| `info_ids` | array | Linked info event IDs |
| `is_archived` | boolean \| null | Archived flag |
| `os` | object \| null | Operating system metadata |
| `ota_updates` | object \| null | OTA update metadata |
| `platform` | string \| null | Platform |
| `project_id` | string \| null | Numeric project ID |
| `releases` | array | Associated releases |
| `sdk` | object \| null | SDK metadata |
| `started_at` | string \| null | Replay start timestamp |
| `tags` | object | Replay tags |
| `trace_ids` | array | Linked trace IDs |
| `urls` | array | Visited URLs |
| `user` | object \| null | User metadata |
| `warning_ids` | array | Linked warning event IDs |

**Examples:**

```bash
# List recent replays (project auto-detected)
sentry replay list

# List recent replays for a project
sentry replay list my-org/frontend

# Search across all projects in an organization
sentry replay list my-org/ --query "environment:production"

# Change the time window and sort
sentry replay list my-org/frontend --period 24h --sort errors

# Find replays for a user
sentry replay list my-org/frontend -q "user.email:foo@example.com"

# Filter by environments
sentry replay list my-org/frontend -e production -e canary

# Show more results
sentry replay list my-org/frontend --limit 50

# Fetch the next page
sentry replay list my-org/frontend -c next

# Fetch the previous page
sentry replay list my-org/frontend -c prev

# Output as JSON
sentry replay list my-org/frontend --json

# Find a project across organizations
sentry replay list frontend
```

### `sentry replay view [<org>/<project>] <replay-id-or-url>`

View a Session Replay

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <replay-id-or-url>` | [&lt;org&gt;/&lt;project&gt;] &lt;replay-id or trace-id&gt; or &lt;replay-url&gt; |

**Flags:**
- `-w, --web - Open in browser`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `activity` | array | Summarized replay activity |
| `activity[].timestampMs` | number \| null | Milliseconds since UNIX epoch for the activity event |
| `activity[].label` | string | Activity label |
| `activity[].details` | array | Supplemental activity details |
| `browser` | object \| null | Browser metadata |
| `count_dead_clicks` | number \| null | Dead click count |
| `count_errors` | number \| null | Associated error count |
| `count_infos` | number \| null | Info event count |
| `count_rage_clicks` | number \| null | Rage click count |
| `count_segments` | number \| null | Recording segment count |
| `count_urls` | number \| null | Visited URL count |
| `count_warnings` | number \| null | Warning event count |
| `device` | object \| null | Device metadata |
| `dist` | string \| null | Distribution |
| `duration` | number \| null | Replay duration in seconds |
| `environment` | string \| null | Environment |
| `error_ids` | array | Linked error IDs |
| `finished_at` | string \| null | Replay finish timestamp |
| `has_viewed` | boolean \| null | Whether the current user has viewed the replay |
| `id` | string | Replay ID |
| `info_ids` | array | Linked info event IDs |
| `is_archived` | boolean \| null | Archived flag |
| `os` | object \| null | Operating system metadata |
| `ota_updates` | object \| null | OTA update metadata |
| `platform` | string \| null | Platform |
| `project_id` | string \| null | Numeric project ID |
| `releases` | array | Associated releases |
| `sdk` | object \| null | SDK metadata |
| `started_at` | string \| null | Replay start timestamp |
| `tags` | object | Replay tags |
| `trace_ids` | array | Linked trace IDs |
| `urls` | array | Visited URLs |
| `user` | object \| null | User metadata |
| `warning_ids` | array | Linked warning event IDs |
| `clicks` | array | Replay click summaries |
| `replay_type` | string \| null | Replay type |
| `org` | string | Organization slug |
| `relatedIssues` | array | Replay-related issues |
| `relatedIssues[].eventId` | string | Replay-linked event ID |
| `relatedIssues[].issueId` | string \| null | Resolved issue ID |
| `relatedIssues[].shortId` | string \| null | Resolved issue short ID |
| `relatedIssues[].title` | string \| null | Resolved issue title |
| `relatedTraces` | array | Replay-related traces |
| `relatedTraces[].traceId` | string | Replay-linked trace ID |
| `relatedTraces[].errorCount` | number \| null | Trace error count |
| `relatedTraces[].logCount` | number \| null | Trace log count |
| `relatedTraces[].performanceIssueCount` | number \| null | Trace performance issue count |
| `relatedTraces[].spanCount` | number \| null | Trace span count |

**Examples:**

```bash
# View a replay by ID (organization and project auto-detected)
sentry replay view 346789a703f6454384f1de473b8b9fcc

# View a replay in an explicit organization
sentry replay view my-org/346789a703f6454384f1de473b8b9fcc

# View a replay with explicit org/project context
sentry replay view my-org/frontend/346789a703f6454384f1de473b8b9fcc

# View a replay from its URL
sentry replay view https://sentry.io/organizations/my-org/explore/replays/346789a703f6454384f1de473b8b9fcc/

# View the replay linked to a trace
sentry replay view my-org/frontend/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

# Open a replay in the browser
sentry replay view my-org/346789a703f6454384f1de473b8b9fcc --web
```

### `sentry replay download [<org>/<project>] <replay-id-or-url>`

Download a Session Replay as rrweb JSON

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <replay-id-or-url>` | [&lt;org&gt;/&lt;project&gt;] &lt;replay-id or trace-id&gt; or &lt;replay-url&gt; |

**Flags:**
- `-o, --output <value> - Output path, or - for stdout (default: <replay-id>.rrweb.json in the current directory)`
- `-f, --force - Replace the output file if it already exists`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `replayId` | string | ID of the replay downloaded |
| `output` | string | Path the rrweb JSON was written to |
| `segmentCount` | number | Recording segments fetched |
| `eventCount` | number | rrweb events written |
| `durationMs` | number | Replay duration in milliseconds |

**Examples:**

```bash
# Download a replay as rrweb JSON to ./<replay-id>.rrweb.json
sentry replay download my-org/346789a703f6454384f1de473b8b9fcc

# Choose where the file goes
sentry replay download my-org/346789a703f6454384f1de473b8b9fcc --output ./replay.json

# Write the rrweb JSON to stdout
sentry replay download my-org/346789a703f6454384f1de473b8b9fcc --output - | jq length

# Download from a replay URL
sentry replay download https://sentry.io/organizations/my-org/explore/replays/346789a703f6454384f1de473b8b9fcc/
```

### `sentry replay explore [<target>]`

Query replays by their fields

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-F, --field <value>... - API field or aggregate (repeatable). E.g., title, "count()", "p50(span.duration)"`
- `-q, --query <value> - Search query (Sentry search syntax)`
- `-s, --sort <value> - Sort field (prefix with - for desc, e.g., "-count()")`
- `-e, --environment <value>... - Environment filter (repeatable, comma-separated)`
- `-n, --limit <value> - Number of table rows (1-1000, default: 25)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "24h")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**Examples:**

```bash
# Filter replays by activity level
sentry replay explore my-org/cli -F activity -F duration -F count_errors --period 7d
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
