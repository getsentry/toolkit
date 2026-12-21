---
name: sentry-cli-member
version: 4.10.0-dev.0
description: Work with Sentry organization members
requires:
  bins: ["sentry"]
  auth: true
---

# Member Commands

Work with Sentry organization members

### `sentry member list [<org/project>]`

List organization members

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all), &lt;org&gt;/&lt;name&gt; or &lt;name&gt; (a project, else matching names), or a name glob (&lt;org&gt;/web-*) |

**Flags:**
- `-n, --limit <value> - Maximum number of members to list - (default: "25")`
- `--teams - Fetch each member's teams (one request per member)`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `pending` | boolean | Whether the member has no user account linked yet, as with an invite that hasn't been accepted |
| `expired` | boolean | Whether the member's invite has expired |
| `inviteStatus` | string \| null | Invite status |
| `dateCreated` | string | When the member was added or invited |
| `id` | string | Organization member ID |
| `email` | string | Email address of the member's user, or the invited email address if they have no account yet |
| `name` | string | Display name of the member's user, or their email address if they have no account yet |
| `orgRole` | string | ID of the member's organization role |
| `teams` | array | Slugs of the member's teams; fetched only with --teams or --fields teams |
| `orgSlug` | string | Organization slug |

**Examples:**

```bash
# List members (organization auto-detected)
sentry member list

# List the members of an organization
sentry member list my-org/

# List the members who can be assigned a project's issues
sentry member list my-org/web

# Only members whose name or email matches a glob
sentry member list 'my-org/jane*'

# Show the teams of each member of a project's teams
sentry member list my-org/web --teams

# Output as JSON
sentry member list my-org/ --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
