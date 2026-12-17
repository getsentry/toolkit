---
name: sentry-cli-project
version: 4.9.0-dev.0
description: Work with Sentry projects
requires:
  bins: ["sentry"]
  auth: true
---

# Project Commands

Work with Sentry projects

### `sentry project create [<org>/]<name>:<platform>...`

Create one or more projects

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/]<name>:<platform>...` | One or more project name and platform pairs |

**Flags:**
- `-t, --team <value> - Team to create the project under`
- `--default-rules - Create the default alert rule for the project (on by default)`
- `-n, --dry-run - Show what would happen without making changes`

**Examples:**

```bash
# Create a project (every project is a name:platform pair)
sentry project create my-new-app:javascript-nextjs

# Create several projects with their own platforms
sentry project create web:javascript api:python-django worker:node

# Create under a specific organization and team
sentry project create my-org/my-new-app:python --team backend-team

# Create a project without the default alert rule
sentry project create my-app:node --no-default-rules

# Preview without creating
sentry project create my-new-app:node --dry-run

# Output the created project as JSON
sentry project create my-app:go --json
```

### `sentry project delete <org/project>`

Delete a project

**Destructive:** This command deletes data or makes changes that can't easily be undone. Use `--dry-run` to preview the changes first. Confirm with the user before running it.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/project>` | &lt;org&gt;/&lt;project&gt; or &lt;project&gt; (search across orgs) |

**Flags:**
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`
- `-n, --dry-run - Show what would happen without making changes`

**Examples:**

```bash
# Delete a project (prompts for confirmation)
sentry project delete my-org/old-project

# Delete without confirmation
sentry project delete my-org/old-project --yes

# Preview the deletion
sentry project delete my-org/old-project --dry-run
```

### `sentry project edit [<org/project>]`

Rename a project or change its slug or platform

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/&lt;project&gt; or &lt;project&gt; (search across orgs) |

**Flags:**
- `--name <value> - New display name`
- `--slug <value> - New slug, unique in the organization`
- `--platform <value> - New platform, e.g. python-django`

**JSON Fields** (use `--json --fields` to select specific fields):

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
| `environments` | array | Environments seen in the project's events |
| `latestRelease` | object \| null | Latest release of the project |
| `organization` | object | Organization (detail responses only) |

**Examples:**

```bash
# Rename a project
sentry project edit my-org/web --name "Web Frontend"

# Change the slug
sentry project edit my-org/web --slug web-frontend

# Change the platform
sentry project edit my-org/web --platform javascript-nextjs
```

### `sentry project list [<org/project>]`

List projects

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all), &lt;org&gt;/&lt;name&gt; or &lt;name&gt; (a project, else matching names), or a name glob (&lt;org&gt;/web-*) |

**Flags:**
- `-n, --limit <value> - Maximum number of projects to list - (default: "25")`
- `-p, --platform <value> - Filter by platform (e.g., javascript, python)`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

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
| `environments` | array | Environments seen in the project's events |
| `latestRelease` | object \| null | Latest release of the project |
| `organization` | object | Organization (detail responses only) |
| `orgSlug` | string | Organization slug |

**Examples:**

```bash
# List projects (organization auto-detected)
sentry project list

# List all projects in an organization
sentry project list my-org/

# Several projects in the same organization
sentry project list my-org/frontend,backend

# Filter by platform
sentry project list my-org/ --platform javascript

# Only projects whose slug or name matches a glob
sentry project list 'my-org/web-*'

# Projects named like 'frontend' (fuzzy when nothing matches exactly)
sentry project list my-org/frontnd

# Find a project across organizations
sentry project list frontend

# Fetch the next page
sentry project list my-org/ -c next

# Show more results
sentry project list my-org/ --limit 50

# Output as JSON
sentry project list my-org/ --json
```

### `sentry project members [<org/project>]`

List the users and teams that can be assigned a project's issues

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/&lt;project&gt; or &lt;project&gt; (search across orgs) |

**Flags:**
- `-q, --query <value> - Case-insensitive text to match against member names and emails, and team slugs and names`
- `-n, --limit <value> - Maximum number of members to list - (default: "100")`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `project` | string | Project slug |
| `members` | array | Members of the teams with access, up to --limit |
| `omittedMembers` | number | Matching members left out by --limit |
| `teams` | array | Teams with access to the project |

**Examples:**

```bash
# List a project's members and teams
sentry project members my-org/web

# Find a member by name or email
sentry project members my-org/web --query jane@example.com

# Output as JSON
sentry project members my-org/web --json
```

### `sentry project view [<org/project>]`

View details of a project

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/&lt;project&gt; or &lt;project&gt; (search) |

**Flags:**
- `-w, --web - Open in browser`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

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
| `environments` | array | Environments seen in the project's events |
| `latestRelease` | object \| null | Latest release of the project |
| `organization` | object | Organization (detail responses only) |
| `dsn` | string \| null | Primary DSN |

**Examples:**

```bash
# View the auto-detected project
sentry project view

# View project details
sentry project view my-org/frontend

# Open the project in the browser
sentry project view my-org/frontend -w

# Find a project across organizations
sentry project view frontend
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
