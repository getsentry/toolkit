---
name: sentry-cli-team
version: 4.10.0-dev.0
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

# Preview without creating
sentry team create my-org/backend --dry-run
```

### `sentry team link <team> <org/project>`

Give a team access to a project

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<team>` | Team slug or ID |
| `<org/project>` | &lt;org&gt;/&lt;project&gt; or &lt;project&gt; (search across orgs) |

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `project` | string | Project slug |
| `team` | string | Slug of the team linked or unlinked |
| `dryRun` | boolean | True when --dry-run made no change |
| `teams` | array | Teams with access to the project (current ones with --dry-run) |
| `teams[].id` | string | Team ID |
| `teams[].slug` | string | Team slug |
| `teams[].name` | string | Team name |

**Examples:**

```bash
# Give a team access
sentry team link frontend my-org/web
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

### `sentry team unlink <team> <org/project>`

Remove a team's access to a project

**Destructive:** This command deletes data or makes changes that can't easily be undone. Use `--dry-run` to preview the changes first. Confirm with the user before running it.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<team>` | Team slug or ID |
| `<org/project>` | &lt;org&gt;/&lt;project&gt; or &lt;project&gt; (search across orgs) |

**Flags:**
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `project` | string | Project slug |
| `team` | string | Slug of the team linked or unlinked |
| `dryRun` | boolean | True when --dry-run made no change |
| `teams` | array | Teams with access to the project (current ones with --dry-run) |
| `teams[].id` | string | Team ID |
| `teams[].slug` | string | Team slug |
| `teams[].name` | string | Team name |

**Examples:**

```bash
# Remove a team's access (prompts for confirmation)
sentry team unlink frontend my-org/web

# Remove without confirmation
sentry team unlink frontend my-org/web --yes

# Preview the change
sentry team unlink frontend my-org/web --dry-run
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
