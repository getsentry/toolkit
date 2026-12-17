---
name: sentry-cli-platform
version: 4.9.0-dev.0
description: List, view, and detect Sentry platforms and their SDKs
requires:
  bins: ["sentry"]
  auth: true
---

# Platform Commands

List, view, and detect Sentry platforms and their SDKs

### `sentry platform detect [<path>]`

Detect the Sentry platforms of the apps in a directory

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<path>]` | Directory to search (default: the current directory) |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `path` | string | Directory that was searched |
| `apps` | array | Apps found, shallowest first |

**Examples:**

```bash
# Detect the current directory
sentry platform detect

# Detect another directory, as JSON
sentry platform detect ./apps/web --json
```

### `sentry platform list`

List all valid Sentry platform identifiers

**Flags:**
- `-q, --search <value> - Filter platforms by substring`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `platform` | string | Platform identifier, as `project create <name>:<platform>` takes it |
| `sdk` | string \| null | Release registry ID of the SDK that sets it up, such as sentry.python |
| `package` | string \| null | The SDK's package, as <registry>:<name>, such as pypi:sentry-sdk |
| `version` | string \| null | Latest version of the package |
| `repoUrl` | string \| null | The SDK's repository |
| `docsUrl` | string \| null | The SDK's docs |
| `wizard` | string \| null | Integration of the wizard command that sets it up, such as nextjs |

**Examples:**

```bash
# List all valid Sentry platform identifiers
sentry platform list

# Filter by substring
sentry platform list --search python

# Output as JSON
sentry platform list --json
```

### `sentry platform view <platform>`

View the SDK that sets up a Sentry platform

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<platform>` | Platform identifier, such as javascript-nextjs |

**Flags:**
- `-w, --web - Open the SDK's docs in the browser`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `platform` | string | Platform identifier, as `project create <name>:<platform>` takes it |
| `sdk` | string \| null | Release registry ID of the SDK that sets it up, such as sentry.python |
| `package` | string \| null | The SDK's package, as <registry>:<name>, such as pypi:sentry-sdk |
| `version` | string \| null | Latest version of the package |
| `repoUrl` | string \| null | The SDK's repository |
| `docsUrl` | string \| null | The SDK's docs |
| `wizard` | string \| null | Integration of the wizard command that sets it up, such as nextjs |

**Examples:**

```bash
# View the SDK for Next.js
sentry platform view javascript-nextjs

# Open the SDK's docs in the browser
sentry platform view python-django -w

# Output as JSON
sentry platform view node --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
