---
name: sentry-cli-local
version: 4.10.0-dev.0
description: Sentry for local development
requires:
  bins: ["sentry"]
  auth: true
---

# Local Commands

Sentry for local development

### `sentry local daemon start`

Start the Local control-plane daemon

**Flags:**
- `--foreground - Run in the foreground`
- `--host <value> - Loopback host - (default: "localhost")`
- `--port <value> - Control-plane port (default: 8969, or a free port if it is taken)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `host` | string | Loopback host the daemon listens on |
| `pid` | number | Daemon process ID |
| `port` | number | Control-plane port |
| `version` | number | Discovery protocol version |

### `sentry local daemon status`

Show Local control-plane status

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `daemon` | object \| null | The running daemon; null when none runs |

### `sentry local daemon stop`

Stop the Local control-plane daemon

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `stopped` | boolean | Whether a running daemon was stopped |
| `reason` | string | Why nothing was stopped (not running) |
| `capturingSessions` | array | Open sessions the stop ended; their apps still send to it |
| `capturingSessions[].id` | string | Session ID |
| `capturingSessions[].label` | string | Session label |

### `sentry local daemon restart`

Restart the Local control-plane daemon

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `host` | string | Loopback host the daemon listens on |
| `pid` | number | Daemon process ID |
| `port` | number | Control-plane port |
| `version` | number | Discovery protocol version |

### `sentry local envelope list <session...>`

List retained envelopes for a Local session

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session...>` | Session ID or name |

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `envelopes` | array | Retained envelopes, oldest first |
| `envelopes[].id` | string | Envelope ID |
| `envelopes[].contentType` | string | Content type it was sent with |
| `envelopes[].itemTypes` | array | Type of each item, such as event, transaction, or log |

### `sentry local envelope view <session envelope...>`

View a raw Local envelope

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session envelope...>` | Session and envelope ID |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Envelope ID |
| `contentType` | string | Content type it was sent with |
| `data` | string | The raw envelope, base64-encoded |

### `sentry local event list <session> [<process>...]`

List decoded events for a Local session

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session> [<process>...]` | Session ID or name, then the processes whose events to list (all when none are named) |

**Flags:**
- `--type <value>... - Only list events of this type (repeatable)`
- `-n, --limit <value> - Show only the newest N`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `events` | array | Decoded envelopes, oldest first; with --limit, the newest of them |
| `events[].eventId` | string | Event ID, <replay_id>:<segment_id> for a replay segment, or the envelope ID |
| `events[].envelopeId` | string | Envelope ID |
| `events[].itemTypes` | array | Type of each item |
| `events[].type` | string | error, message, or the item type, such as transaction, log, or span |
| `events[].level` | string | Event or log level |
| `events[].title` | string | Error, message, log text, or transaction or span name |
| `events[].timestamp` | string | When the SDK recorded it, ISO 8601 |
| `events[].traceId` | string | Trace ID, when the item or envelope header has one |
| `events[].count` | number | Logs in a log batch, or spans in a span batch |
| `events[].process` | string | Process of a `local run --session` that sent it: its --app name, or its position |
| `events[].receivedAt` | string | When the receiver accepted it, ISO 8601 |

### `sentry local event view <session event...>`

View a decoded Local event

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session event...>` | Session and event ID, or its first 8+ characters |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `eventId` | string | Event ID, <replay_id>:<segment_id> for a replay segment, or the envelope ID |
| `envelopeId` | string | Envelope ID |
| `itemTypes` | array | Type of each item |
| `type` | string | error, message, or the item type, such as transaction, log, or span |
| `level` | string | Event or log level |
| `title` | string | Error, message, log text, or transaction or span name |
| `timestamp` | string | When the SDK recorded it, ISO 8601 |
| `traceId` | string | Trace ID, when the item or envelope header has one |
| `count` | number | Logs in a log batch, or spans in a span batch |
| `process` | string | Process of a `local run --session` that sent it: its --app name, or its position |
| `receivedAt` | string | When the receiver accepted it, ISO 8601 |
| `envelope` | unknown | The decoded envelope: [header, [[item header, payload], …]] |

### `sentry local log list <session> [<process>...]`

List logs in a Local session

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session> [<process>...]` | Session ID or name, then the processes whose logs to list (all when none are named) |

**Flags:**
- `--level <value> - Only list logs at this level or more severe`
- `-n, --limit <value> - Show only the newest N - (default: "100")`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `logs` | array | Logs, oldest first; with --limit, the newest of them |
| `logs[].body` | string | Log text, without ANSI codes |
| `logs[].level` | string | Level the SDK sent, such as info, warn, or error |
| `logs[].timestamp` | number | When the SDK wrote it, epoch seconds |
| `logs[].traceId` | string | Trace it was written in |
| `logs[].spanId` | string | Span it was written in |
| `logs[].process` | string | Process of a `local run --session` that sent it: its --app name, or its position |
| `hasMore` | boolean | Whether --limit left out older logs |

### `sentry local serve`

Start the local dev server and tail events

**Flags:**
- `-p, --port <value> - Port to listen on (default: 8969)`
- `-H, --host <value> - Hostname to bind to - (default: "localhost")`
- `-q, --quiet - Suppress per-envelope tail output`
- `-f, --filter <value>... - Only show items of this type (repeatable: error, transaction, log, ai)`
- `-a, --attributes - Also show SDK attributes, under each transaction, span and log or in JSON`
- `-o, --open - Open Sentry Local UI in the browser`
- `--max-envelopes <value> - Maximum envelopes retained by this receiver or session`
- `-A, --allowed-origin <value>... - Also let browser pages from this origin or hostname reach the receiver (repeatable)`
- `--otlp - Also take OTLP/HTTP traces and logs on port 4318, the default of OpenTelemetry exporters`
- `--session <value> - Create a daemon-owned telemetry session with this label`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `schema_version` | number | Version of the record format, bumped on breaking changes |
| `type` | string | error, message, invalid, transaction, span, log, replay_event, replay_recording, or the envelope item type |
| `timestamp` | number | Epoch seconds |
| `envelope_id` | string | ID of the envelope the record came in |
| `event_id` | string | Event ID, when the SDK sent one |
| `trace_id` | string | Trace ID |
| `span_id` | string | Span ID (span records) |
| `level` | string | Level the SDK sent, such as error, warning, or warn |
| `message` | string | Error, message, or log text |
| `error_type` | string | Exception type (error records) |
| `logger` | string | Logger name (error and message records) |
| `filename` | string | File of the most relevant stack frame (error records) |
| `lineno` | number | Line of that frame |
| `colno` | number | Column of that frame |
| `function` | string | Function of that frame |
| `op` | string | Operation (transaction and span records) |
| `label` | string | Display name (transaction and span records) |
| `metadata` | array | Details shown next to the label, such as the model |
| `duration_ms` | number | Duration in milliseconds |
| `status` | string | Status (transaction and span records) |
| `span_count` | number | Number of spans (transaction records) |
| `failed_span_count` | number | Number of failed spans, when any failed (transaction records) |
| `attributes` | object | Custom attributes; with --attributes, also the ones the SDK adds |
| `source` | string | Where the record came from, such as server or browser |
| `replay_id` | string | Replay ID (replay records) |
| `segment_id` | number | Replay segment number (replay records) |

**Examples:**

```bash
# Start the server and tail events
sentry local serve

# Use a custom port
sentry local serve --port 9000

# Receive into a daemon session that outlives this terminal
sentry local serve --session worker

# Only show errors and logs (filter out transactions)
sentry local serve -f error -f log

# Only show AI/agent spans
sentry local serve -f ai

# Suppress per-envelope tail output
sentry local serve --quiet

# Stream JSON records for scripts and agents
sentry local serve --json

# Let a browser app on a custom dev origin send events
sentry local serve -A https://myapp.local

# Also receive OpenTelemetry on port 4318, where exporters send by default
sentry local serve --otlp

# Start the server and open the Sentry Local UI
sentry local serve --open
```

### `sentry local session create <name...>`

Create a Local telemetry session

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<name...>` | Optional session label |

**Flags:**
- `--clientId <value> - Idempotency key for retried agent session creation`
- `--host <value> - Loopback host - (default: "localhost")`
- `--port <value> - Control-plane port (default: 8969, or a free port if it is taken)`
- `--max-envelopes <value> - Maximum envelopes retained by this receiver or session - (default: "500")`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Session ID |
| `label` | string | Session label |
| `cwd` | string | Working directory it was created in |
| `clientId` | string | Idempotency key it was created with |
| `createdAt` | number | Creation time, epoch milliseconds |
| `lastActivityAt` | number | Time of its last envelope or change, epoch milliseconds |
| `state` | string | open takes envelopes; retained keeps them after close |
| `expiresAt` | number | When a retained session is deleted, epoch milliseconds |
| `maxEnvelopes` | number | Envelopes it retains at most |
| `ingestUrl` | string | URL that takes its envelopes |
| `streamUrl` | string | URL that streams its telemetry |
| `dsn` | string | DSN that sends to it |

### `sentry local session retention <session...>`

View or change session envelope retention

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session...>` | Session ID or name |

**Flags:**
- `--max-envelopes <value> - Maximum envelopes retained by this receiver or session`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `maxEnvelopes` | number | Envelopes it retains at most |
| `retainedEnvelopes` | number | Envelopes it holds now |

### `sentry local session list`

List Local telemetry sessions

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `sessions` | array | Sessions, most recently active first |
| `sessions[].id` | string | Session ID |
| `sessions[].label` | string | Session label |
| `sessions[].cwd` | string | Working directory it was created in |
| `sessions[].clientId` | string | Idempotency key it was created with |
| `sessions[].createdAt` | number | Creation time, epoch milliseconds |
| `sessions[].lastActivityAt` | number | Time of its last envelope or change, epoch milliseconds |
| `sessions[].state` | string | open takes envelopes; retained keeps them after close |
| `sessions[].expiresAt` | number | When a retained session is deleted, epoch milliseconds |
| `sessions[].maxEnvelopes` | number | Envelopes it retains at most |

### `sentry local session view <session...>`

View a Local telemetry session and the processes of its runs

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session...>` | Session ID or name |

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Session ID |
| `label` | string | Session label |
| `cwd` | string | Working directory it was created in |
| `clientId` | string | Idempotency key it was created with |
| `createdAt` | number | Creation time, epoch milliseconds |
| `lastActivityAt` | number | Time of its last envelope or change, epoch milliseconds |
| `state` | string | open takes envelopes; retained keeps them after close |
| `expiresAt` | number | When a retained session is deleted, epoch milliseconds |
| `maxEnvelopes` | number | Envelopes it retains at most |
| `ingestUrl` | string | URL that takes its envelopes |
| `streamUrl` | string | URL that streams its telemetry |
| `dsn` | string | DSN that sends to it |
| `processes` | array | Processes of the session's runs, in start order; missing from an older daemon |
| `processes[].name` | string | Process name: its --app name, or its position |
| `processes[].command` | string | Command line it runs |
| `processes[].state` | string | starting, running, restarting, or exited |
| `processes[].pid` | number | Process ID while it runs |
| `processes[].startedAt` | number | When it last started, epoch milliseconds |
| `processes[].restarts` | number | How often it was restarted |
| `processes[].exitCode` | number | Exit code once it exited on its own |
| `processes[].signal` | string | Signal that ended it |
| `processes[].ready` | boolean | Whether it runs and its readiness_probe, if any, passes, or it exited with success; missing from an older run |
| `processes[].runPid` | number | Process ID of its run, when `run --detach` started it |

### `sentry local session close <session...>`

Close a Local telemetry session

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session...>` | Session ID or name |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Session ID |
| `label` | string | Session label |
| `cwd` | string | Working directory it was created in |
| `clientId` | string | Idempotency key it was created with |
| `createdAt` | number | Creation time, epoch milliseconds |
| `lastActivityAt` | number | Time of its last envelope or change, epoch milliseconds |
| `state` | string | open takes envelopes; retained keeps them after close |
| `expiresAt` | number | When a retained session is deleted, epoch milliseconds |
| `maxEnvelopes` | number | Envelopes it retains at most |

### `sentry local session restart <session> [<process>...]`

Restart the processes of a Local session's runs

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session> [<process>...]` | Session ID or name, then the processes to restart (all when none are named) |

**Flags:**
- `--timeout <value> - Give up after N seconds and exit 124 (0 = wait as long as it takes; defaults to 30 s)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `processes` | array | Processes of the session's runs, in start order |
| `processes[].name` | string | Process name: its --app name, or its position |
| `processes[].command` | string | Command line it runs |
| `processes[].state` | string | starting, running, restarting, or exited |
| `processes[].pid` | number | Process ID while it runs |
| `processes[].startedAt` | number | When it last started, epoch milliseconds |
| `processes[].restarts` | number | How often it was restarted |
| `processes[].exitCode` | number | Exit code once it exited on its own |
| `processes[].signal` | string | Signal that ended it |
| `processes[].ready` | boolean | Whether it runs and its readiness_probe, if any, passes, or it exited with success; missing from an older run |
| `processes[].runPid` | number | Process ID of its run, when `run --detach` started it |

### `sentry local session reset <session...>`

Clear a Local telemetry session

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session...>` | Session ID or name |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `ok` | boolean | Always true |

### `sentry local trace list <session> [<process>...]`

List traces in a Local session

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session> [<process>...]` | Session ID or name, then the processes whose traces to list (all when none are named) |

**Flags:**
- `-n, --limit <value> - Show only the newest N`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `traces` | array | Traces of the session, latest start first; with --limit, the newest of them |
| `traces[].traceId` | string | Trace ID |
| `traces[].root` | string | Name of the earliest root span, or of the first error when there are no spans |
| `traces[].rootOp` | string | Operation of the earliest root span |
| `traces[].startTimestamp` | number | Earliest start, epoch seconds |
| `traces[].durationMs` | number | From the earliest start to the latest end, milliseconds |
| `traces[].spanCount` | number | Spans in the trace |
| `traces[].failedSpanCount` | number | Spans with a failed status |
| `traces[].errorCount` | number | Error and message events |
| `traces[].logCount` | number | Logs |
| `traces[].processes` | array | Processes of a `local run --session` that sent some of it, by --app name or position |

### `sentry local trace view <session trace-id...>`

View a Local trace as a span tree

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session trace-id...>` | Session and trace ID, or its first 8+ characters |

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `traceId` | string | Trace ID |
| `root` | string | Name of the earliest root span, or of the first error when there are no spans |
| `rootOp` | string | Operation of the earliest root span |
| `startTimestamp` | number | Earliest start, epoch seconds |
| `durationMs` | number | From the earliest start to the latest end, milliseconds |
| `spanCount` | number | Spans in the trace |
| `failedSpanCount` | number | Spans with a failed status |
| `errorCount` | number | Error and message events |
| `logCount` | number | Logs |
| `processes` | array | Processes of a `local run --session` that sent some of it, by --app name or position |
| `spans` | array | Root spans in the shape of the trace API's spans (span_id, op, description, start_timestamp, duration, status), each with its children, errors and logs nested |
| `errors` | array | Errors whose span is not in the session |
| `errors[].eventId` | string | Event ID |
| `errors[].level` | string | Event level |
| `errors[].title` | string | Error or message |
| `errors[].timestamp` | number | When the SDK recorded it, epoch seconds |
| `logs` | array | Logs whose span is not in the session |
| `logs[].level` | string | Log level |
| `logs[].body` | string | Log text |
| `logs[].timestamp` | number | When the SDK recorded it, epoch seconds |

### `sentry local run <command...>`

Run a command with the local dev server enabled

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<command...>` | Command to run, or several quoted commands to start together. One word before -- or with --app names the session |

**Flags:**
- `-p, --port <value> - Port for the local server (default: 8969)`
- `--host <value> - Hostname for the local server - (default: "localhost")`
- `-f, --filter <value>... - Only show items of this type (repeatable: error, transaction, log, ai)`
- `-V, --verify - Wait for the app's first event (of the --filter types, if set), or, with several commands or --session, for a trace that links two services, then exit`
- `-t, --timeout <value> - Stop the child after N seconds and exit 124 (0 = no timeout; defaults to 30 s in --verify mode, which exits 64). With --detach or --wait, stop waiting and leave the run going - (default: "0")`
- `-a, --attributes - Also show SDK attributes, under each transaction, span and log or in JSON`
- `-o, --open - Open Sentry Local UI in the browser`
- `--max-envelopes <value> - Maximum envelopes retained by this receiver or session`
- `--capture-output - Record the app's stdout and stderr as logs; --no-capture-output leaves the app its terminal`
- `-A, --allowed-origin <value>... - Also let browser pages from this origin or hostname reach the receiver (repeatable)`
- `--app <value>... - Start a named app through the shell, as in --app web='npm run dev' (repeatable)`
- `--session <value> - Capture into the open daemon session with this label, or create one`
- `-d, --detach - Leave the run in the background once its processes have started`
- `-w, --wait - Like --detach, but return only once every process is ready, by its readiness_probe if it has one`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `schema_version` | number | Version of the record format, bumped on breaking changes |
| `type` | string | error, message, invalid, transaction, span, log, replay_event, replay_recording, or the envelope item type |
| `timestamp` | number | Epoch seconds |
| `envelope_id` | string | ID of the envelope the record came in |
| `event_id` | string | Event ID, when the SDK sent one |
| `trace_id` | string | Trace ID |
| `span_id` | string | Span ID (span records) |
| `level` | string | Level the SDK sent, such as error, warning, or warn |
| `message` | string | Error, message, or log text |
| `error_type` | string | Exception type (error records) |
| `logger` | string | Logger name (error and message records) |
| `filename` | string | File of the most relevant stack frame (error records) |
| `lineno` | number | Line of that frame |
| `colno` | number | Column of that frame |
| `function` | string | Function of that frame |
| `op` | string | Operation (transaction and span records) |
| `label` | string | Display name (transaction and span records) |
| `metadata` | array | Details shown next to the label, such as the model |
| `duration_ms` | number | Duration in milliseconds |
| `status` | string | Status (transaction and span records) |
| `span_count` | number | Number of spans (transaction records) |
| `failed_span_count` | number | Number of failed spans, when any failed (transaction records) |
| `attributes` | object | Custom attributes; with --attributes, also the ones the SDK adds |
| `source` | string | Where the record came from, such as server or browser |
| `replay_id` | string | Replay ID (replay records) |
| `segment_id` | number | Replay segment number (replay records) |

**Examples:**

```bash
# Run a Node.js dev server with the local server enabled
sentry local run -- npm run dev

# Run a Django dev server with the local server enabled
sentry local run -- python manage.py runserver

# Capture into a daemon session, inspect it after the app exits, then clean up
sentry local run web -- npm run dev
sentry local session list --json
sentry local session view web --json
sentry local session retention web --max-envelopes 2000
sentry local event list web --json
sentry local event view web <event-id> --json
sentry local envelope list web --json
sentry local envelope view web <envelope-id> --json
sentry local session reset web
sentry local session close web
sentry local daemon status
sentry local daemon stop

# Start two services and check that a trace crosses them (send a request that does while it waits)
sentry local run --verify --timeout 120 --app web='npm run dev' --app api='python manage.py runserver'

# Name two services in a session, then restart one after a fix
sentry local run app --app api='python manage.py runserver' --app web='npm run dev'
sentry local session restart app api

# Start the project's processes in the background, wait until they are ready, then read their logs and stop them
sentry local run --wait --timeout 60 --session app
sentry local log list app
sentry local session close app

# Run your app and open the Sentry Local UI
sentry local run --open -- npm run dev

# Let a browser app on a custom dev origin send events
sentry local run -A https://myapp.local -- npm run dev

# Stream agent-relevant JSON records without SDK housekeeping envelopes
sentry local run --json -f error -f transaction -f log -f ai -- npm run dev
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
