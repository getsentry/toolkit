---
name: sentry-cli-monitor
version: 4.10.0-dev.0
description: Work with Sentry cron monitors
requires:
  bins: ["sentry"]
  auth: true
---

# Monitor Commands

Work with Sentry cron monitors

### `sentry monitor run <monitor-slug command...>`

Wrap a command with cron monitor check-ins

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<monitor-slug command...>` | Monitor slug followed by the command to run |

**Flags:**
- `--dsn <value> - DSN to send check-ins to (overrides SENTRY_DSN env var)`
- `-e, --environment <value> - Environment of the monitor - (default: "production")`
- `-s, --schedule <value> - Upsert the monitor with this crontab schedule (e.g. '0 * * * *')`
- `--check-in-margin <value> - Minutes after the expected check-in before it is missed`
- `--max-runtime <value> - Minutes a check-in may run before timing out`
- `--timezone <value> - Timezone of the schedule, tz database string`
- `--failure-issue-threshold <value> - Consecutive failures before an issue is created`
- `--recovery-threshold <value> - Consecutive successes before an issue is resolved`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `monitorSlug` | string | Monitor slug |
| `checkInId` | string | ID of the run's check-ins |
| `environment` | string | Environment of the check-ins |
| `status` | string | Status of the closing check-in: ok when the command exited 0 |
| `exitCode` | number | Exit code of the command (128+N when killed by signal N) |
| `duration` | number | Run time in seconds |
| `output` | array | The lines the command wrote, in order: stream (stdout or stderr) and text |
| `output[].stream` | string | Stream of an output record: stdout or stderr |
| `output[].text` | string | A line the wrapped command wrote (output records) |

**Examples:**

```bash
# Wrap a command with cron monitor check-ins (DSN-based)
SENTRY_DSN=https://examplePublicKey@o0.ingest.sentry.io/0 sentry monitor run nightly-job -- python manage.py cron

# The -- separator is optional when the command has no flags
sentry monitor run nightly-job npm run task

# Create or update the monitor on the first check-in
sentry monitor run nightly-job -s "0 0 * * *" --max-runtime 30 --timezone UTC -- ./backup.sh

# Change a monitor's settings and keep its schedule (needs a login)
sentry monitor run nightly-job --max-runtime 60 -- ./backup.sh

# Print the lines the command wrote, from the JSON object
sentry monitor run nightly-job --json -- ./backup.sh | jq -r '.output[].text'
```

### `sentry monitor list [<org/project>]`

List cron monitors

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all), &lt;org&gt;/&lt;name&gt; or &lt;name&gt; (a project, else matching names), or a name glob (&lt;org&gt;/web-*) |

**Flags:**
- `-n, --limit <value> - Maximum number of monitors to list - (default: "25")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Monitor ID |
| `slug` | string | Monitor slug |
| `name` | string | Monitor name |
| `status` | string | Monitor status (e.g. active, disabled) |
| `isMuted` | boolean | Whether the monitor is muted |
| `config` | object | Schedule configuration |
| `dateCreated` | string | Creation date (ISO 8601) |
| `project` | object | Owning project |
| `orgSlug` | string | Organization slug |

**Examples:**

```bash
# List monitors (organization auto-detected)
sentry monitor list

# List cron monitors in an organization
sentry monitor list my-org/

# Fetch the next page
sentry monitor list my-org/ -c next

# Only monitors whose slug or name matches a glob
sentry monitor list 'my-org/nightly-*'

# Monitors named like 'nightly' (fuzzy when nothing matches exactly)
sentry monitor list my-org/nigthly

# Output as JSON
sentry monitor list --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
