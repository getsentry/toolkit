---
name: sentry-cli-team
version: 4.9.0-dev.0
description: Work with Sentry teams
requires:
  bins: ["sentry"]
  auth: true
---

# Team Commands

Work with Sentry teams

### `sentry team create <org/slug>`

Create a team

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/slug>` | [&lt;org&gt;/]&lt;slug&gt; - Slug of the new team |

**Flags:**
- `--name <value> - Display name (default: the slug)`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Team ID (absent with --dry-run) |
| `slug` | string | Team slug |
| `name` | string | Team name |
| `dateCreated` | string \| null | When the team was created (ISO 8601) |
| `isMember` | boolean | Whether the requesting user is a member of the team |
| `teamRole` | string \| null | The requesting user's role in the team |
| `memberCount` | number | Number of members in the team |
| `orgSlug` | string | Organization slug |
| `dryRun` | boolean | True when --dry-run made no change |

**Examples:**

```bash
# Create a team (auto-detect org)
sentry team create backend

# Create a team in a specific org
sentry team create my-org/backend

# Give the team a display name
sentry team create my-org/backend --name "Backend Team"

# Preview without creating
sentry team create my-org/backend --dry-run
```

### `sentry team list [<org/project>]`

List teams

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all), &lt;org&gt;/&lt;name&gt; or &lt;name&gt; (a project, else matching names), or a name glob (&lt;org&gt;/web-*) |

**Flags:**
- `-n, --limit <value> - Maximum number of teams to list - (default: "25")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Team ID |
| `slug` | string | Team slug |
| `name` | string | Team name |
| `dateCreated` | string \| null | When the team was created (ISO 8601) |
| `isMember` | boolean | Whether the requesting user is a member of the team |
| `teamRole` | string \| null | The requesting user's role in the team |
| `memberCount` | number | Number of members in the team |
| `orgSlug` | string | Organization slug |

**Examples:**

```bash
# List teams (organization auto-detected)
sentry team list

# List teams in an organization
sentry team list my-org/

# Fetch the next page
sentry team list my-org/ -c next

# Only teams whose slug or name matches a glob
sentry team list 'my-org/back*'

# Teams named like 'backend' when no such project exists (fuzzy)
sentry team list my-org/backnd

# Output as JSON
sentry team list --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
