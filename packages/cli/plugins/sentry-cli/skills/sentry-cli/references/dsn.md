---
name: sentry-cli-dsn
version: 4.10.0-dev.0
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

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | Name of the client key |
| `isActive` | boolean | Whether the client key accepts events |
| `dateCreated` | string \| null | When the client key was created (ISO 8601) |
| `org` | string | Organization slug |
| `project` | string | Project slug |
| `dsn` | string | Public DSN to configure SDKs with |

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

### `sentry dsn create [<org>/<project>/]<name>`

Create a DSN

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<name>` | [&lt;org&gt;/&lt;project&gt;/]&lt;name&gt; - Name of the new key |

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

### `sentry dsn rename [<org>/<project>/]<key> <new-name>`

Rename a DSN

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<key> <new-name>` | [&lt;org&gt;/&lt;project&gt;/]&lt;key-id-or-name&gt; or &lt;dsn&gt;, then the key's new name |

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

**Examples:**

```bash
# Rename the key named Default
sentry dsn rename my-org/my-project/Default Production

# Rename a key, naming it by its DSN
sentry dsn rename https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42 Production
```

### `sentry dsn enable [<org>/<project>/]<key>`

Enable a DSN

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<key>` | [&lt;org&gt;/&lt;project&gt;/]&lt;key-id-or-name&gt; or &lt;dsn&gt; - Key ID, name, or public DSN |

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

**Examples:**

```bash
# Enable the key named Staging
sentry dsn enable my-org/my-project/Staging

# Enable a key, naming it by its DSN
sentry dsn enable https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42
```

### `sentry dsn disable [<org>/<project>/]<key>`

Disable a DSN

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<key>` | [&lt;org&gt;/&lt;project&gt;/]&lt;key-id-or-name&gt; or &lt;dsn&gt; - Key ID, name, or public DSN |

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

**Examples:**

```bash
# Disable the key named Staging
sentry dsn disable my-org/my-project/Staging

# Disable a key, naming it by its DSN
sentry dsn disable https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42
```

### `sentry dsn rate-limit [<org>/<project>/]<key> <limit>`

Set or remove a DSN's rate limit

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<key> <limit>` | [&lt;org&gt;/&lt;project&gt;/]&lt;key-id-or-name&gt; or &lt;dsn&gt;, then &lt;count&gt;/&lt;seconds&gt; or none |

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
| `warnings` | array | The change Sentry did not save: a rate limit on a plan without DSN rate limits. Omitted when Sentry saved it. |

**Examples:**

```bash
# Accept at most 1000 events per hour
sentry dsn rate-limit my-org/my-project/Production 1000/3600

# Remove the rate limit
sentry dsn rate-limit my-org/my-project/Production none
```

### `sentry dsn loader [<org>/<project>/]<key>`

Change a DSN's Loader Script settings

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>/]<key>` | [&lt;org&gt;/&lt;project&gt;/]&lt;key-id-or-name&gt; or &lt;dsn&gt; - Key ID, name, or public DSN |

**Flags:**
- `--performance - Tracing (performance monitoring)`
- `--replay - Session Replay`
- `--debug - Debug bundle with SDK logging`
- `--feedback - User Feedback`
- `--logs-and-metrics - Logs and metrics (SDK 10.0.0 or later)`
- `--sdk-version <value> - JavaScript SDK version to serve, such as latest or 10.x`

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

**Examples:**

```bash
# Turn on Session Replay and turn off the debug bundle
sentry dsn loader my-org/my-project/Production --replay --no-debug

# Serve the latest 10.x SDK
sentry dsn loader my-org/my-project/Production --sdk-version 10.x
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
