---
name: sentry-cli-dsn
version: 4.9.0-dev.0
description: Manage Sentry DSNs
requires:
  bins: ["sentry"]
  auth: true
---

# Dsn Commands

Manage Sentry DSNs

### `sentry dsn list [<org/project>]`

List DSNs

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-n, --limit <value> - Maximum number of DSNs to list - (default: "25")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**Examples:**

```bash
# List client keys for detected projects, including monorepos
sentry dsn list

# List enabled and disabled DSNs for one project
sentry dsn list my-org/my-project

# List DSNs across all accessible projects in an organization
sentry dsn list my-org/

# Fetch the next page
sentry dsn list my-org/ --limit 10 -c next

# Fetch the previous page
sentry dsn list my-org/ --limit 10 -c prev

# Select public DSN fields as JSON
sentry dsn list my-org/my-project --json --fields name,dsn,isActive
```

### `sentry dsn create <org/project/name...>`

Create a DSN

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/project/name...>` | [&lt;org&gt;/&lt;project&gt;/]&lt;name&gt; - Name of the new key |

**Flags:**
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | ID of the client key, same as its public key |
| `name` | string | Name of the client key |
| `isActive` | boolean | Whether the client key accepts events |
| `rateLimit` | object \| null | Rate limit for events sent with the key. Null when there's none |
| `browserSdkVersion` | string | JavaScript SDK version the Loader serves |
| `dynamicSdkLoaderOptions` | object | Features the JavaScript SDK Loader enables |
| `dateCreated` | string \| null | When the client key was created (ISO 8601) |
| `org` | string | Organization slug |
| `project` | string | Project slug |
| `dsn` | string | Public DSN to configure SDKs with |
| `dryRun` | boolean | True when --dry-run made no change |

**Examples:**

```bash
# Create a DSN named Production for a project
sentry dsn create my-org/my-project/Production

# Create a DSN for the detected project
sentry dsn create Staging

# Print the new DSN only
sentry dsn create my-org/my-project/CI --json --fields dsn

# Preview without creating
sentry dsn create my-org/my-project/Production --dry-run
```

### `sentry dsn edit <org/project/key...>`

Edit a DSN

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/project/key...>` | [&lt;org&gt;/&lt;project&gt;/]&lt;key-id-or-name&gt; or &lt;dsn&gt; - Key ID, name, or public DSN |

**Flags:**
- `--name <value> - New key name (up to 64 characters)`
- `--status <value> - Key status: active accepts events, disabled rejects them`
- `--rate-limit <value> - Events accepted per window, such as 1000/3600 (window up to 86400 seconds), or none to remove the limit`
- `--loader-sdk-version <value> - JavaScript SDK version the Loader Script serves, such as latest or 10.x`
- `--loader-performance - Loader Script: tracing (performance monitoring)`
- `--loader-replay - Loader Script: Session Replay`
- `--loader-debug - Loader Script: debug bundle with SDK logging`
- `--loader-feedback - Loader Script: User Feedback`
- `--loader-logs-and-metrics - Loader Script: logs and metrics (SDK 10.0.0 or later)`
- `--settings <value> - JSON file of settings keyed by flag name, such as {"status": "disabled"} ("-" reads standard input)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | ID of the client key, same as its public key |
| `name` | string | Name of the client key |
| `isActive` | boolean | Whether the client key accepts events |
| `rateLimit` | object \| null | Rate limit for events sent with the key. Null when there's none |
| `browserSdkVersion` | string | JavaScript SDK version the Loader serves |
| `dynamicSdkLoaderOptions` | object | Features the JavaScript SDK Loader enables |
| `dateCreated` | string \| null | When the client key was created (ISO 8601) |
| `org` | string | Organization slug |
| `project` | string | Project slug |
| `dsn` | string | Public DSN to configure SDKs with |
| `warnings` | array | Requested changes Sentry did not save, such as a rate limit on a plan without DSN rate limits. Omitted when every change was saved. |

**Examples:**

```bash
# Rename a key, naming it by its current name
sentry dsn edit my-org/my-project/Default --name Production

# Disable a key, naming it by its DSN
sentry dsn edit my-org/my-project https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42 --status disabled

# Accept at most 1000 events per hour
sentry dsn edit my-org/my-project/0123456789abcdef0123456789abcdef --rate-limit 1000/3600

# Remove the rate limit
sentry dsn edit my-org/my-project/Production --rate-limit none

# Turn on Session Replay and turn off debug in the Loader Script
sentry dsn edit my-org/my-project/Production --loader-replay --no-loader-debug

# Apply settings from standard input
echo '{"status": "active", "loader-feedback": true}' | sentry dsn edit my-org/my-project/Production --settings -
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
