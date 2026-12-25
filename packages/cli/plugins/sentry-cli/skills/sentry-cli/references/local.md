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

### `sentry local serve`

Start the local dev server and tail events

**Flags:**
- `-p, --port <value> - Port to listen on (default: 8969)`
- `-H, --host <value> - Hostname to bind to; with 0.0.0.0, other machines can read the events - (default: "localhost")`
- `-q, --quiet - Suppress per-envelope tail output`
- `-f, --filter <value>... - Only show items of this type (repeatable: error, transaction, log, ai)`
- `-a, --attributes - Also show SDK attributes, under each transaction, span and log or in JSON`
- `-o, --open - Open Sentry Local UI in the browser`
- `--max-envelopes <value> - Maximum envelopes retained by this session`
- `-A, --allowed-origin <value>... - Also let browser pages from this origin or hostname reach the session (repeatable)`
- `--session <value> - Capture into the open session with this name, or create one (default: the directory name)`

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

# Receive into a session with a name of its own
sentry local serve --session worker

# Only show errors and logs (filter out transactions)
sentry local serve -f error -f log

# Only show AI/agent spans
sentry local serve -f ai

# Suppress per-envelope tail output
sentry local serve --quiet

# Stream JSON records for scripts and agents
sentry local serve --json

# Let pages of a custom origin send to a hard-coded localhost:8969
sentry local serve -A https://myapp.local

# Start the server and open the Sentry Local UI
sentry local serve --open
```

### `sentry local session create <name...>`

Create a Local telemetry session

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<name...>` | Session name (default: the directory name) |

**Flags:**
- `--clientId <value> - Idempotency key for retried agent session creation`
- `--host <value> - Loopback host - (default: "localhost")`
- `--port <value> - Control-plane port (default: 8969, or a free port if it is taken)`
- `--max-envelopes <value> - Maximum envelopes retained by this session - (default: "500")`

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
- `--max-envelopes <value> - Maximum envelopes retained by this session`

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
- `--max-envelopes <value> - Maximum envelopes retained by this session`
- `--capture-output - Record the app's output as logs; --no-capture-output gives the app its terminal back`
- `-A, --allowed-origin <value>... - Also let browser pages from this origin or hostname reach the session (repeatable)`
- `--app <value>... - Start a named app through the shell, as in --app web='npm run dev' (repeatable). It runs in the folder with its name, if there is one; web@root runs in the current folder`
- `--app-cwd <value>... - Folder that a named app runs in, as in --app-cwd api=services/api (repeatable)`
- `--session <value> - Capture into the open session with this name, or create one (default: the directory name)`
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
sentry issue list @local/web --json
sentry issue view @local/<issue-id> --json
sentry trace list @local/web --json
sentry trace view @local/<trace-id> --json
sentry log list @local/web --json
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
sentry local tail app --once
sentry local session close app

# Run your app and open the Sentry Local UI
sentry local run --open -- npm run dev

# Let pages of a custom origin send to a hard-coded localhost:8969
sentry local run -A https://myapp.local -- npm run dev

# Stream agent-relevant JSON records without SDK housekeeping envelopes
sentry local run --json -f error -f transaction -f log -f ai -- npm run dev
```

### `sentry local tail <session...>`

Show what a session captured, then follow it

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<session...>` | Session ID or name |

**Flags:**
- `-f, --filter <value>... - Only show items of this type (repeatable: error, transaction, log, ai)`
- `-a, --attributes - Also show SDK attributes, under each transaction, span and log or in JSON`
- `--once - Print what the session holds, then exit`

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
# Start an app in the background, then watch its output
sentry local run --session web --detach -- npm run dev
sentry local tail web

# Print what the session holds now, and exit
sentry local tail web --once

# Only show errors
sentry local tail web -f error

# Print it as JSON records
sentry local tail web --once --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
