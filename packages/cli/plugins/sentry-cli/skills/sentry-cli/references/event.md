---
name: sentry-cli-event
version: 4.10.0-dev.0
description: View, list, query, and send Sentry events
requires:
  bins: ["sentry"]
  auth: true
---

# Event Commands

View, list, query, and send Sentry events

### `sentry event view [<org>/<project>] [<event-id>...]`

View details of one or more events

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] [<event-id>...]` | [&lt;org&gt;/&lt;project&gt;] [&lt;event-id&gt;...] - Target (optional) and event IDs, or a selector (default: @latest) |

**Flags:**
- `-w, --web - Open in browser`
- `--spans <value> - Span tree depth limit (number, "all" for unlimited, "no" to disable) - (default: "3")`
- `--thread <value> - Thread to show: thread ID, exact name, or @all (default: the crashed thread)`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | ID of the event |
| `groupID` | string \| null | ID of the issue the event belongs to |
| `eventID` | string | UUID-format event ID |
| `projectID` | string | ID of the project the event belongs to |
| `message` | string \| null | Event message |
| `title` | string | Event title |
| `location` | string \| null | Source location of the event, such as a file and line |
| `platform` | string \| null | Platform of the event, such as python or javascript |
| `dateReceived` | string \| null | When Sentry received the event (ISO 8601) |
| `size` | number \| null | Size of the event payload in bytes |
| `entries` | array | Event interfaces, such as exception, breadcrumbs and request, each with a type and data |
| `dist` | string \| null | Distribution of the release the event was sent with |
| `packages` | object | Modules loaded when the event occurred, keyed by module name with their versions |
| `type` | string | Event type, such as error, default or transaction |
| `metadata` | object | Event metadata |
| `occurrence` | object \| unknown \| null | Issue occurrence data for events in non-error issues, such as performance issues. Null otherwise |
| `_meta` | object | Metadata about changes Sentry made to the event's fields, such as data scrubbing or trimming |
| `user` | object \| null | User context of the event |
| `tags` | array | Tags attached to the event |
| `tags[].query` | string | Search query that matches this tag's user, such as user.email:"user@example.com". Only set for user tags |
| `tags[].key` | string | Tag key |
| `tags[].value` | string \| null | Tag value, or null when ingestion rejected it (`_meta.tags` holds why) |
| `contexts` | object \| null | Contexts of the event, such as device, os, browser and runtime, keyed by alias |
| `sdk` | object \| null | SDK that sent the event |
| `context` | object \| null | Additional data sent with the event in its extra field |
| `errors` | array | Errors Sentry found while processing the event |
| `errors[].type` | string | Type of the processing error, such as invalid_data or js_no_source |
| `errors[].message` | string | Human-readable message of the error |
| `errors[].data` | object | Details of the error, such as the name of the invalid field. Other keys depend on the error type |
| `crashFile` | string \| null | Crash report attachment of the event, if any |
| `culprit` | string \| null | Function or module that caused the event |
| `dateCreated` | string | When the event occurred (ISO 8601) |
| `fingerprints` | array | Grouping hashes calculated for the event |
| `groupingConfig` | object | Grouping configuration used to group the event |
| `startTimestamp` | number | When the transaction started, as a Unix timestamp in seconds |
| `endTimestamp` | number | When the transaction ended, as a Unix timestamp in seconds |
| `measurements` | object \| null | Measurements recorded for the transaction, such as web vitals, keyed by name |
| `breakdowns` | object \| null | Span operation breakdowns for the transaction, keyed by breakdown name |
| `release` | object \| null | Release the event was sent with. Null when the event has no release |
| `userReport` | object \| null | User feedback submitted for the event. Null when there's none |
| `sdkUpdates` | array | Suggested updates for the SDK that sent the event |
| `resolvedWith` | array | How the event's stack frames were resolved during processing, such as which source map lookup method was used |
| `nextEventID` | string \| null | ID of the next event in the issue. Null for the latest event or when adjacentEvents is collapsed |
| `previousEventID` | string \| null | ID of the previous event in the issue. Null for the first event or when adjacentEvents is collapsed |
| `formatted` | object | Event rendered as Markdown, XML, or JSON; only returned for API requests with llmFormat |
| `trace` | object \| null | Trace context, or null when unavailable |
| `attachments` | array | Event attachments; each includes metadata and an absolute authenticated download URL |
| `attachments[].id` | string | ID of the attachment |
| `attachments[].event_id` | string | ID of the event the attachment belongs to |
| `attachments[].type` | string | Type of the attachment, such as event.attachment or event.minidump |
| `attachments[].name` | string | File name of the attachment |
| `attachments[].mimetype` | string \| null | MIME type of the attachment |
| `attachments[].dateCreated` | string | When the attachment was stored (ISO 8601) |
| `attachments[].size` | number | Size of the attachment in bytes |
| `attachments[].headers` | object | Legacy field. Only contains Content-Type, which matches mimetype |
| `attachments[].sha1` | string \| null | Legacy field, always null |
| `attachments[].download` | string | Absolute authenticated API URL for the attachment bytes |
| `threads` | array | Sentry's default thread (the crashed thread, else the first with a stack trace), the --thread match, or every thread with --thread @all; empty when the event has no threads |
| `threads[].id` | number \| string \| null | Thread ID |
| `threads[].name` | string \| null | Thread name |
| `threads[].state` | string \| null | Thread state, such as RUNNABLE |
| `threads[].crashed` | boolean | Whether the thread crashed |
| `threads[].current` | boolean | Whether the thread was current when the event was captured |
| `threads[].frameCount` | number | Frames in the thread's stack trace |
| `threads[].stacktrace` | object \| null | The thread's stack trace, or null when it has none |
| `stacktrace` | object \| null | The event-level stack trace, when the event has no threads but has one, as on a captured message |
| `suspectCommit` | object \| null | Commit Sentry suspects caused the event. Fetched only when --fields names it |
| `codeLocation` | object \| null | Repository file of the event's most relevant in-app frame, from the project's code mappings. Fetched only when --fields names it |
| `agentConversations` | array | AI agent conversations in the event's trace. Fetched only when --fields names it |
| `agentConversations[].conversationId` | string |  |
| `agentConversations[].spanId` | string \| null |  |

**Examples:**

```bash
# View an event
sentry event view abc123def456abc123def456abc12345

# Get the suspect commit and code location as JSON
sentry event view abc123def456abc123def456abc12345 --json --fields eventID,suspectCommit,codeLocation

# View a specific event using an issue short ID
sentry event view PROJ-ABC 7388f6a62b7d436ab77bb5365f97a1ac

# View a specific event with an explicit organization
sentry event view my-org/PROJ-ABC 7388f6a62b7d436ab77bb5365f97a1ac

# View the latest event for an issue
sentry event view PROJ-ABC

# View the latest event of the most recent unresolved issue in a project
sentry event view my-org/my-project

# View the latest event of the most frequent issue
sentry event view @most_frequent

# Show another thread's stack trace, by ID or exact name
sentry event view abc123def456abc123def456abc12345 --thread main

# Show every thread's stack trace
sentry event view abc123def456abc123def456abc12345 --thread @all

# Open in the browser
sentry event view abc123def456abc123def456abc12345 -w

# Download an attachment the event lists
sentry event attachment download my-org/my-project/abc123def456abc123def456abc12345 123456

# View an event in an explicit project
sentry event view my-org/my-project abc123def456abc123def456abc12345

# View several events, finding the project across organizations
sentry event view my-project abc123def456abc123def456abc12345 def456abc123def456abc123def45678

# View an event that Sentry Local captured, with no login
sentry event view @local/abc123def456abc123def456abc12345
```

### `sentry event list <issue>`

List events for an issue

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue>` | Issue: @latest, @most_frequent, &lt;org&gt;/ID, &lt;org&gt;/&lt;project&gt;#ID, &lt;project&gt;-suffix, ID, suffix, or quoted search text |

**Flags:**
- `-n, --limit <value> - Number of events (1-1000) - (default: "25")`
- `-q, --query <value> - Search query (Sentry search syntax)`
- `--full - Include full event body (stacktraces)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "7d")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Internal event ID |
| `event.type` | string | Event type (error, default, transaction) |
| `groupID` | string \| null | ID of the issue the event belongs to |
| `eventID` | string | UUID-format event ID |
| `projectID` | string | ID of the project the event belongs to |
| `message` | string | Event message |
| `title` | string | Event title |
| `location` | string \| null | Source location of the event, such as a file and line |
| `culprit` | string \| null | Function or module that caused the event |
| `user` | object \| null | User context of the event |
| `tags` | array | Tags attached to the event |
| `tags[].query` | string | Search query that matches this tag's user, such as user.email:"user@example.com". Only set for user tags |
| `tags[].key` | string | Tag key |
| `tags[].value` | string \| null | Tag value, or null when ingestion rejected it (`_meta.tags` holds why) |
| `platform` | string \| null | Platform of the event, such as python or javascript |
| `dateCreated` | string | When the event occurred (ISO 8601) |
| `crashFile` | string \| null | Crash report attachment of the event, if any |
| `metadata` | object | Event metadata |

**Examples:**

```bash
# List events for an issue (short ID)
sentry event list PROJ-ABC

# List events for an issue (numeric ID)
sentry event list 123456789

# List events for the most recent issue
sentry event list @latest --limit 50

# Filter by search query
sentry event list PROJ-ABC --query "browser:Chrome"

# Include full event bodies (stacktraces)
sentry event list PROJ-ABC --full

# Limit results and time range
sentry event list PROJ-ABC --limit 50 --period 24h

# Fetch the next page
sentry event list PROJ-ABC -c next

# Fetch the previous page
sentry event list PROJ-ABC -c prev

# Output as JSON
sentry event list PROJ-ABC --json
```

### `sentry event send <target-or-file...>`

Send a Sentry event

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<target-or-file...>` | Optional DSN/project target followed by JSON event file path(s) |

**Flags:**
- `-m, --message <value>... - Event message (repeat for multi-line)`
- `-a, --message-arg <value>... - Arguments for message template (repeat for multiple)`
- `-l, --level <value> - Event severity level - (default: "error")`
- `-r, --release <value> - Release version`
- `-d, --dist <value> - Distribution identifier`
- `-E, --env <value> - Environment name (e.g. production, staging)`
- `-p, --platform <value> - Platform identifier (default: other)`
- `-t, --tag <value>... - Tag as KEY:VALUE (repeat for multiple)`
- `-e, --extra <value>... - Extra data as KEY:VALUE (repeat for multiple)`
- `-u, --user <value>... - User info as KEY:VALUE — id, email, username, ip_address, or custom`
- `-f, --fingerprint <value>... - Custom fingerprint part (repeat for multiple)`
- `--timestamp <value> - Event timestamp (Unix epoch, ISO 8601, or RFC 2822)`
- `--no-environ - Do not include environment variables in the event`
- `--logfile <value> - Path to a log file — last 100 lines are attached as breadcrumbs`
- `--with-categories - Parse 'CATEGORY: message' prefixes from logfile breadcrumbs`
- `--raw - Send file contents as-is without parsing`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `eventId` | string | ID of the event sent |
| `file` | string | File the event was read from, when it came from one |

**Examples:**

```bash
# Send an error event (default level)
sentry event send -m "Something went wrong"

# Specify level, release, and environment
sentry event send -m "Deploy check" -l info -r 1.0.0 -E production

# Add tags and extra data
sentry event send -m "Payment failed" --tag env:prod --tag region:us-east --extra amount:99.99

# Set user context
sentry event send -m "Login error" --user id:42 --user email:alice@example.com

# Custom fingerprint to group related events together
sentry event send -m "DB timeout" --fingerprint db-timeout --fingerprint {{ default }}

# Send a serialized Sentry Event object
sentry event send ./crash.json

# Send without re-parsing (raw mode)
sentry event send --raw ./crash.json

# Send a pre-built envelope
sentry event send --raw ./captured.envelope

# Send with an explicit DSN
sentry event send "https://examplePublicKey@o0.ingest.sentry.io/0" -m "Test"

# Send to a project (logged-in session; the CLI fetches its sole active DSN)
sentry event send my-project -m "Test"

# Send to an org/project target
sentry event send my-org/my-project -m "Test"
```

### `sentry event analytics [<org/project>]`

Analytics for events Sentry accepted and dropped

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/&lt;project&gt; or &lt;project&gt; (search) |

**Flags:**
- `-d, --dataset <value> - Dropped-data type: errors, spans, logs, metrics - (default: "errors")`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "7d")`
- `-b, --time-series <value> - Query time series (default: auto; optional bucket duration, e.g., 15m)`
- `-i, --interval <value> - Alias of --time-series`
- `--outcome <value> - Count only drops with this outcome`
- `--reason <value> - Count only drops with this reason, such as spike_protection`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `outcome` | string | Outcome code: accepted, or a drop such as rate_limited or filtered |
| `label` | string | Human-readable outcome label |
| `reason` | string | Reason within the outcome (e.g. spike_protection); accepted for accepted volume |
| `category` | string | Data category (e.g. error, span) |
| `events` | number | Events in this slice |
| `share` | number | Fraction of total volume (0-1), not a percentage string |
| `tags` | array | Drop classification: intentional or unintentional; empty for accepted |
| `series` | array | With --time-series: the slice's events per bucket over the whole range, oldest first; 0 when none |
| `series[].start` | number | Start of the bucket, in milliseconds since the Unix epoch |
| `series[].end` | number | End of the bucket, in milliseconds since the Unix epoch |
| `series[].count` | number | Events in the bucket |

**Examples:**

```bash
# Accepted and dropped event analytics for a project
sentry event analytics my-org/my-project

# Analytics for a different dataset
sentry event analytics my-org/my-project --dataset spans

# Widen the time range
sentry event analytics my-org/my-project --period 7d

# Hourly time series of the last day
sentry event analytics my-org/my-project --period 24h --time-series 1h

# Only drops from spike protection
sentry event analytics my-org/my-project --outcome rate_limited --reason spike_protection

# Select specific JSON fields
sentry event analytics my-org/my-project --json --fields outcome,reason,events
```

### `sentry event attachment list [<org>/<project>/]<event-id>`

List an event's attachments

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<event-id>` | [&lt;org&gt;/&lt;project&gt;/]&lt;event-id&gt; - The event |

**Flags:**
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | ID of the attachment |
| `event_id` | string | ID of the event the attachment belongs to |
| `type` | string | Type of the attachment, such as event.attachment or event.minidump |
| `name` | string | File name of the attachment |
| `mimetype` | string \| null | MIME type of the attachment |
| `dateCreated` | string | When the attachment was stored (ISO 8601) |
| `size` | number | Size of the attachment in bytes |
| `headers` | object | Legacy field. Only contains Content-Type, which matches mimetype |
| `sha1` | string \| null | Legacy field, always null |
| `download` | string | Absolute authenticated API URL for the attachment bytes |

**Examples:**

```bash
# List an event's attachments
sentry event attachment list my-org/my-project/abc123def456abc123def456abc12345

# Find the project from the event ID
sentry event attachment list abc123def456abc123def456abc12345

# Select JSON fields
sentry event attachment list abc123def456abc123def456abc12345 --json --fields id,name,download
```

### `sentry event attachment view [<org>/<project>/]<event-id> <attachment>`

Show an event attachment in the terminal

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<event-id> <attachment>` | [&lt;org&gt;/&lt;project&gt;/]&lt;event-id&gt; &lt;attachment&gt; - The event, and the attachment's numeric ID or file name |

**Flags:**
- `-q, --quiet - Print only the attachment's content, without its metadata`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | ID of the attachment |
| `event_id` | string | ID of the event the attachment belongs to |
| `type` | string | Type of the attachment, such as event.attachment or event.minidump |
| `name` | string | File name of the attachment |
| `mimetype` | string \| null | MIME type of the attachment |
| `dateCreated` | string | When the attachment was stored (ISO 8601) |
| `size` | number | Size of the attachment in bytes |
| `headers` | object | Legacy field. Only contains Content-Type, which matches mimetype |
| `sha1` | string \| null | Legacy field, always null |
| `download` | string | Absolute authenticated API URL for the attachment bytes |
| `content` | string \| null | The attachment's text, when it is UTF-8 text; null for images and other binary files |

**Examples:**

```bash
# Show an attachment
sentry event attachment view my-org/my-project/abc123def456abc123def456abc12345 123456

# Show an attachment by its file name
sentry event attachment view abc123def456abc123def456abc12345 app.log

# Print only the attachment's content
sentry event attachment view abc123def456abc123def456abc12345 app.log --quiet

# Read a text attachment as JSON
sentry event attachment view abc123def456abc123def456abc12345 123456 --json --fields name,content
```

### `sentry event attachment download [<org>/<project>/]<event-id> <attachment>`

Download an event attachment

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<event-id> <attachment>` | [&lt;org&gt;/&lt;project&gt;/]&lt;event-id&gt; &lt;attachment&gt; - The event, and the attachment's numeric ID or file name |

**Flags:**
- `-o, --output <value> - Output path, or - for stdout (default: the attachment's name in the current directory)`
- `-f, --force - Replace the output file if it already exists`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | ID of the attachment |
| `event_id` | string | ID of the event the attachment belongs to |
| `type` | string | Type of the attachment, such as event.attachment or event.minidump |
| `name` | string | File name of the attachment |
| `mimetype` | string \| null | MIME type of the attachment |
| `dateCreated` | string | When the attachment was stored (ISO 8601) |
| `size` | number | Size of the attachment in bytes |
| `headers` | object | Legacy field. Only contains Content-Type, which matches mimetype |
| `sha1` | string \| null | Legacy field, always null |
| `download` | string | Absolute authenticated API URL for the attachment bytes |
| `output` | string | Local path the attachment was written to |

**Examples:**

```bash
# Download an attachment
sentry event attachment download my-org/my-project/abc123def456abc123def456abc12345 123456

# Download an attachment by its file name
sentry event attachment download abc123def456abc123def456abc12345 screenshot.png

# Choose where the file goes
sentry event attachment download abc123def456abc123def456abc12345 123456 --output ./screenshot.png

# Write the attachment to stdout
sentry event attachment download abc123def456abc123def456abc12345 123456 --output - > screenshot.png
```

### `sentry event explore [<target>]`

Query aggregate error data

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-F, --field <value>... - API field or aggregate (repeatable). E.g., title, "count()", "p50(span.duration)"`
- `-q, --query <value> - Search query (Sentry search syntax)`
- `-s, --sort <value> - Sort field (prefix with - for desc, e.g., "-count()")`
- `-n, --limit <value> - Number of table rows (1-1000, default: 25), or of groups in a grouped time series (1-10, default: 9)`
- `-b, --time-series <value> - Query time series (default: auto; optional bucket duration, e.g., 15m)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "24h")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**Examples:**

```bash
# Top errors in the last 24 hours, scoped to a project
sentry event explore my-org/cli

# All projects in an organization
sentry event explore my-org/

# Bare project slug (searches across organizations)
sentry event explore cli

# Auto-detect the project from DSN/config
sentry event explore

# Errors with user impact for a specific UTC window
sentry event explore my-org/cli -F title -F "count()" -F "count_unique(user)" --period "2024-01-15T00:00:00Z..2024-01-16T00:00:00Z"

# Filter by error type (combined with the project filter)
sentry event explore my-org/cli -F title -F "count()" -q "error.type:TypeError" --period 1h

# Errors of one environment
sentry event explore my-org/cli -q "environment:production"

# Hourly errors for the 9 releases with the most errors
sentry event explore my-org/cli -F release -F "count()" --time-series 1h --period 24h

# Events and users of one error issue over 14 days, as on its issue page (error issues only)
sentry event explore my-org/cli -q "issue:CLI-1A" -F "count()" -F "count_unique(user)" --period 14d --time-series 4h

# Error counts in 15-minute buckets over the last hour
sentry event explore my-org/cli --time-series 15m --period 1h

# Pipe JSON to jq
sentry event explore my-org/cli -F title -F "count()" --json | jq '.data[:5]'

# List errors that Sentry Local captured, with no login
sentry event explore @local/web -F id -F title -F timestamp
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
