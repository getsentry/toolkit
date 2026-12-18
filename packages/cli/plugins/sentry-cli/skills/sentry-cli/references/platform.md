---
name: sentry-cli-platform
version: 4.10.0-dev.0
description: List, view, detect, and set Sentry platforms
requires:
  bins: ["sentry"]
  auth: true
---

# Platform Commands

List, view, detect, and set Sentry platforms

### `sentry platform detect [<path>]`

Detect the Sentry platforms of the apps in a directory

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<path>]` | Directory to search (default: the current directory) |

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `path` | string | Directory that was searched |
| `apps` | array | Apps found, shallowest first |
| `apps[].path` | string | App directory relative to `path` ('' for `path` itself) |
| `apps[].platforms` | array | Platforms the app runs on, most likely first: the likeliest candidate above its platform's threshold in each family (javascript, node, python, ...), plus runtimes such as Cloudflare Workers or Electron. Empty when the directory looks like a library. |
| `apps[].candidates` | array | Platforms the app may run on, most likely first |
| `apps[].candidates[].platform` | string | Platform identifier |
| `apps[].candidates[].sdk` | string \| null | Release registry ID of the SDK that sets it up, such as sentry.python |
| `apps[].candidates[].package` | string \| null | The SDK's package, as <registry>:<name>, such as pypi:sentry-sdk |
| `apps[].candidates[].wizard` | string \| null | Integration of the wizard command that sets it up, such as nextjs |
| `apps[].candidates[].confidence` | number | Probability that this is the app's platform, 0 to 1 |
| `apps[].candidates[].level` | string | Confidence level: high, medium, or low |
| `apps[].candidates[].evidence` | array | Files and dependencies that point at the platform |
| `apps[].sentrySdks` | array | Sentry SDK packages the app already depends on |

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

### `sentry platform set <platform> <org/project>`

Change a project's platform

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<platform>` | New platform, e.g. python-django |
| `<org/project>` | &lt;org&gt;/&lt;project&gt; or &lt;project&gt; (search across orgs) |

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Project ID |
| `slug` | string | Project slug |
| `name` | string | Project name |
| `platform` | string \| null | Platform of the project |
| `platforms` | array | Platforms seen in the project's events |
| `dateCreated` | string | When the project was created (ISO 8601) |
| `firstEvent` | string \| null | When the project received its first event (ISO 8601) |
| `status` | string | Project status |
| `isBookmarked` | boolean | Whether the requesting user bookmarked the project |
| `isMember` | boolean | Whether the requesting user is a member of a team with access to the project |
| `hasAccess` | boolean | Whether the requesting user has access to the project |
| `features` | array | Features enabled for the project |
| `team` | object \| null | First team with access to the project; use teams instead |
| `teams` | array | Teams with access to the project |
| `teams[].id` | string | ID of the team |
| `teams[].name` | string | Name of the team |
| `teams[].slug` | string | Slug of the team |
| `environments` | array | Environments seen in the project's events |
| `latestRelease` | object \| null | Latest release of the project |
| `organization` | object | Organization (detail responses only) |

**Examples:**

```bash
# Change the platform
sentry platform set javascript-nextjs my-org/web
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
