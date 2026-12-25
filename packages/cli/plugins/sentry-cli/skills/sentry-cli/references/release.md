---
name: sentry-cli-release
version: 4.10.0-dev.0
description: Work with Sentry releases
requires:
  bins: ["sentry"]
  auth: true
---

# Release Commands

Work with Sentry releases

### `sentry release list [<org/project>] [<query>]`

List releases with adoption and health metrics

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;name&gt; (a project, else matching versions) |
| `[<query>]` | Part of a version, or release search syntax; searches all environments unless -e is set |

**Flags:**
- `-n, --limit <value> - Maximum number of releases to list - (default: "25")`
- `-s, --sort <value> - Sort: date, sessions, users, crash_free_sessions (cfs), crash_free_users (cfu) - (default: "date")`
- `-e, --environment <value>... - Filter by environment (repeatable, comma-separated)`
- `-t, --period <value> - Health data period: 1h, 24h, 48h, 7d, 14d, 30d, or 90d - (default: "14d")`
- `--status <value> - Filter by status: open (default) or archived - (default: "open")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | number | Release ID |
| `version` | string | Release version |
| `shortVersion` | string | Shortened release version |
| `versionInfo` | object \| null | Parsed version information |
| `status` | string | Release status |
| `ref` | string \| null | Version control reference, such as a commit SHA or tag |
| `url` | string \| null | Release URL |
| `dateCreated` | string \| null | When the release was created (ISO 8601) |
| `dateReleased` | string \| null | When the release went live (ISO 8601) |
| `firstEvent` | string \| null | When the release received its first event (ISO 8601) |
| `lastEvent` | string \| null | When the release received its most recent event (ISO 8601) |
| `newGroups` | number | Number of new issues first seen in the release |
| `commitCount` | number | Number of commits in the release |
| `deployCount` | number | Number of deploys of the release |
| `lastCommit` | object \| null | Most recent commit in the release |
| `lastDeploy` | object \| null | Most recent deploy of the release |
| `authors` | array | Authors of the release's commits |
| `owner` | object \| null | Release owner |
| `projects` | array | Projects in the release |
| `projects[].healthData` | object \| null | Release health data for the project. Only included when health data is requested |
| `projects[].dateReleased` | string \| null | When the release was released in the project (ISO 8601) |
| `projects[].dateCreated` | string \| null | When the release was created (ISO 8601) |
| `projects[].dateStarted` | string \| null | When work on the release started (ISO 8601) |
| `projects[].id` | number | ID of the project |
| `projects[].slug` | string | Slug of the project |
| `projects[].name` | string | Name of the project |
| `projects[].platform` | string \| null | Platform of the project |
| `projects[].platforms` | array \| null | Platforms of the project |
| `projects[].hasHealthData` | boolean | Whether the release has session data in the project |
| `projects[].newGroups` | number | Number of new issues first seen in the release in the project |
| `adoptionStages` | object \| null | Adoption stage of the release in each project, keyed by project slug |
| `orgSlug` | string | Organization slug |
| `targetProject` | string | Project slug, when listing several |

**Examples:**

```bash
# List releases (project auto-detected)
sentry release list

# List all releases in an organization
sentry release list my-org/

# List releases for one project
sentry release list my-org/my-project

# Find releases by part of their version
sentry release list my-org/ 1.2

# Find releases from a version up
sentry release list my-org/my-project 'release.version:>=2.0.0'

# Find releases created in the last 30 days
sentry release list my-org/ 'release.created:-30d'

# Search the detected project
sentry release list 1.2

# Show the worst crash-free session rates first
sentry release list --sort cfs

# Filter by environment
sentry release list --environment production

# Show the last 7 days of health data
sentry release list --period 7d

# Output as JSON
sentry release list --json

# Fetch the next page
sentry release list my-org/ -c next
```

### `sentry release view <org/version>`

View release details with health metrics

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version to view |

**Flags:**
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | number | Release ID |
| `version` | string | Release version |
| `shortVersion` | string | Shortened release version |
| `versionInfo` | object \| null | Parsed version information |
| `status` | string | Release status |
| `ref` | string \| null | Version control reference, such as a commit SHA or tag |
| `url` | string \| null | Release URL |
| `dateCreated` | string \| null | When the release was created (ISO 8601) |
| `dateReleased` | string \| null | When the release went live (ISO 8601) |
| `firstEvent` | string \| null | When the release received its first event (ISO 8601) |
| `lastEvent` | string \| null | When the release received its most recent event (ISO 8601) |
| `newGroups` | number | Number of new issues first seen in the release |
| `commitCount` | number | Number of commits in the release |
| `deployCount` | number | Number of deploys of the release |
| `lastCommit` | object \| null | Most recent commit in the release |
| `lastDeploy` | object \| null | Most recent deploy of the release |
| `authors` | array | Authors of the release's commits |
| `owner` | object \| null | Release owner |
| `projects` | array | Projects in the release |
| `projects[].healthData` | object \| null | Release health data for the project. Only included when health data is requested |
| `projects[].dateReleased` | string \| null | When the release was released in the project (ISO 8601) |
| `projects[].dateCreated` | string \| null | When the release was created (ISO 8601) |
| `projects[].dateStarted` | string \| null | When work on the release started (ISO 8601) |
| `projects[].id` | number | ID of the project |
| `projects[].slug` | string | Slug of the project |
| `projects[].name` | string | Name of the project |
| `projects[].platform` | string \| null | Platform of the project |
| `projects[].platforms` | array \| null | Platforms of the project |
| `projects[].hasHealthData` | boolean | Whether the release has session data in the project |
| `projects[].newGroups` | number | Number of new issues first seen in the release in the project |
| `adoptionStages` | object \| null | Adoption stage of the release in each project, keyed by project slug |

**Examples:**

```bash
# View release details
sentry release view 1.0.0

# View a release in an explicit organization
sentry release view my-org/1.0.0

# View a release whose version contains a package name
sentry release view "sentry-cli@0.24.0"

# Output as JSON
sentry release view 1.0.0 --json
```

### `sentry release create <org/version>`

Create a release

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version to create |

**Flags:**
- `-p, --project <value>... - Associate with project(s), repeatable or comma-separated (default: detected project)`
- `--finalize - Immediately finalize the release (set dateReleased)`
- `--ref <value> - Git ref (branch or tag name)`
- `--url <value> - URL to the release source`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | number | Release ID |
| `version` | string | Release version |
| `shortVersion` | string | Shortened release version |
| `versionInfo` | object \| null | Parsed version information |
| `status` | string | Release status |
| `ref` | string \| null | Version control reference, such as a commit SHA or tag |
| `url` | string \| null | Release URL |
| `dateCreated` | string \| null | When the release was created (ISO 8601) |
| `dateReleased` | string \| null | When the release went live (ISO 8601) |
| `firstEvent` | string \| null | When the release received its first event (ISO 8601) |
| `lastEvent` | string \| null | When the release received its most recent event (ISO 8601) |
| `newGroups` | number | Number of new issues first seen in the release |
| `commitCount` | number | Number of commits in the release |
| `deployCount` | number | Number of deploys of the release |
| `lastCommit` | object \| null | Most recent commit in the release |
| `lastDeploy` | object \| null | Most recent deploy of the release |
| `authors` | array | Authors of the release's commits |
| `owner` | object \| null | Release owner |
| `projects` | array | Projects in the release (only slug with --dry-run) |
| `projects[].healthData` | object \| null | Release health data for the project. Only included when health data is requested |
| `projects[].dateReleased` | string \| null | When the release was released in the project (ISO 8601) |
| `projects[].dateCreated` | string \| null | When the release was created (ISO 8601) |
| `projects[].dateStarted` | string \| null | When work on the release started (ISO 8601) |
| `projects[].id` | number | ID of the project |
| `projects[].slug` | string | Slug of the project |
| `projects[].name` | string | Name of the project |
| `projects[].platform` | string \| null | Platform of the project |
| `projects[].platforms` | array \| null | Platforms of the project |
| `projects[].hasHealthData` | boolean | Whether the release has session data in the project |
| `projects[].newGroups` | number | Number of new issues first seen in the release in the project |
| `adoptionStages` | object \| null | Adoption stage of the release in each project, keyed by project slug |
| `dryRun` | boolean | True when --dry-run made no change |

**Examples:**

```bash
# Create a release
sentry release create 1.0.0

# Create a release in an explicit organization
sentry release create my-org/1.0.0

# Create and finalize a release
sentry release create 1.0.0 --finalize

# Create a release for specific projects
sentry release create 1.0.0 --project proj-a,proj-b

# Typical CI release: create, associate commits, finalize, and record a deploy
sentry release create my-org/1.0.0 --project my-project
sentry release set-commits my-org/1.0.0 --auto
sentry release finalize my-org/1.0.0
sentry release deploy my-org/1.0.0 production

# Create a release from a proposed version
sentry release create "$(sentry release propose-version --json | jq -r .version)"

# Set the release ref and URL
sentry release create 1.0.0 --ref main --url https://github.com/org/repo/releases/tag/1.0.0

# Preview without creating
sentry release create 1.0.0 --dry-run
```

### `sentry release finalize <org/version>`

Finalize a release

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version to finalize |

**Flags:**
- `--released <value> - Custom release timestamp (ISO 8601 or Unix timestamp). Defaults to now.`
- `--url <value> - URL for the release`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | number | Release ID |
| `version` | string | Release version |
| `shortVersion` | string | Shortened release version |
| `versionInfo` | object \| null | Parsed version information |
| `status` | string | Release status |
| `ref` | string \| null | Version control reference, such as a commit SHA or tag |
| `url` | string \| null | Release URL |
| `dateCreated` | string \| null | When the release was created (ISO 8601) |
| `dateReleased` | string \| null | When the release went live (ISO 8601) |
| `firstEvent` | string \| null | When the release received its first event (ISO 8601) |
| `lastEvent` | string \| null | When the release received its most recent event (ISO 8601) |
| `newGroups` | number | Number of new issues first seen in the release |
| `commitCount` | number | Number of commits in the release |
| `deployCount` | number | Number of deploys of the release |
| `lastCommit` | object \| null | Most recent commit in the release |
| `lastDeploy` | object \| null | Most recent deploy of the release |
| `authors` | array | Authors of the release's commits |
| `owner` | object \| null | Release owner |
| `projects` | array | Projects in the release |
| `projects[].healthData` | object \| null | Release health data for the project. Only included when health data is requested |
| `projects[].dateReleased` | string \| null | When the release was released in the project (ISO 8601) |
| `projects[].dateCreated` | string \| null | When the release was created (ISO 8601) |
| `projects[].dateStarted` | string \| null | When work on the release started (ISO 8601) |
| `projects[].id` | number | ID of the project |
| `projects[].slug` | string | Slug of the project |
| `projects[].name` | string | Name of the project |
| `projects[].platform` | string \| null | Platform of the project |
| `projects[].platforms` | array \| null | Platforms of the project |
| `projects[].hasHealthData` | boolean | Whether the release has session data in the project |
| `projects[].newGroups` | number | Number of new issues first seen in the release in the project |
| `adoptionStages` | object \| null | Adoption stage of the release in each project, keyed by project slug |
| `dryRun` | boolean | True when --dry-run made no change |
| `org` | string | Organization slug (--dry-run) |
| `released` | string | Release date to set (--dry-run) |

**Examples:**

```bash
# Finalize a release
sentry release finalize 1.0.0

# Finalize a release in an explicit organization
sentry release finalize my-org/1.0.0

# Set a custom release timestamp
sentry release finalize 1.0.0 --released 2025-01-01T00:00:00Z

# Preview without finalizing
sentry release finalize 1.0.0 --dry-run
```

### `sentry release delete <org/version>`

Delete a release

**Destructive:** This command deletes data or makes changes that can't easily be undone. Use `--dry-run` to preview the changes first. Confirm with the user before running it.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version to delete |

**Flags:**
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `deleted` | boolean | Whether the release was deleted |
| `org` | string | Organization slug |
| `version` | string | Release version |
| `dryRun` | boolean | True when --dry-run made no change |

**Examples:**

```bash
# Delete a release (prompts for confirmation)
sentry release delete my-org/1.0.0

# Skip confirmation
sentry release delete my-org/1.0.0 --yes

# Preview without deleting
sentry release delete my-org/1.0.0 --dry-run
```

### `sentry release archive <org/version>`

Archive a release

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version to archive |

**Flags:**
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | number | Release ID |
| `version` | string | Release version |
| `shortVersion` | string | Shortened release version |
| `versionInfo` | object \| null | Parsed version information |
| `status` | string | Release status |
| `ref` | string \| null | Version control reference, such as a commit SHA or tag |
| `url` | string \| null | Release URL |
| `dateCreated` | string \| null | When the release was created (ISO 8601) |
| `dateReleased` | string \| null | When the release went live (ISO 8601) |
| `firstEvent` | string \| null | When the release received its first event (ISO 8601) |
| `lastEvent` | string \| null | When the release received its most recent event (ISO 8601) |
| `newGroups` | number | Number of new issues first seen in the release |
| `commitCount` | number | Number of commits in the release |
| `deployCount` | number | Number of deploys of the release |
| `lastCommit` | object \| null | Most recent commit in the release |
| `lastDeploy` | object \| null | Most recent deploy of the release |
| `authors` | array | Authors of the release's commits |
| `owner` | object \| null | Release owner |
| `projects` | array | Projects in the release |
| `projects[].healthData` | object \| null | Release health data for the project. Only included when health data is requested |
| `projects[].dateReleased` | string \| null | When the release was released in the project (ISO 8601) |
| `projects[].dateCreated` | string \| null | When the release was created (ISO 8601) |
| `projects[].dateStarted` | string \| null | When work on the release started (ISO 8601) |
| `projects[].id` | number | ID of the project |
| `projects[].slug` | string | Slug of the project |
| `projects[].name` | string | Name of the project |
| `projects[].platform` | string \| null | Platform of the project |
| `projects[].platforms` | array \| null | Platforms of the project |
| `projects[].hasHealthData` | boolean | Whether the release has session data in the project |
| `projects[].newGroups` | number | Number of new issues first seen in the release in the project |
| `adoptionStages` | object \| null | Adoption stage of the release in each project, keyed by project slug |
| `dryRun` | boolean | True when --dry-run made no change |
| `org` | string | Organization slug (--dry-run) |

**Examples:**

```bash
# Archive a release (hide it from the default list, but keep it)
sentry release archive 1.0.0

# Archive a release in an explicit organization
sentry release archive my-org/1.0.0

# Preview without archiving
sentry release archive my-org/1.0.0 --dry-run
```

### `sentry release restore <org/version>`

Restore an archived release

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version to restore |

**Flags:**
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | number | Release ID |
| `version` | string | Release version |
| `shortVersion` | string | Shortened release version |
| `versionInfo` | object \| null | Parsed version information |
| `status` | string | Release status |
| `ref` | string \| null | Version control reference, such as a commit SHA or tag |
| `url` | string \| null | Release URL |
| `dateCreated` | string \| null | When the release was created (ISO 8601) |
| `dateReleased` | string \| null | When the release went live (ISO 8601) |
| `firstEvent` | string \| null | When the release received its first event (ISO 8601) |
| `lastEvent` | string \| null | When the release received its most recent event (ISO 8601) |
| `newGroups` | number | Number of new issues first seen in the release |
| `commitCount` | number | Number of commits in the release |
| `deployCount` | number | Number of deploys of the release |
| `lastCommit` | object \| null | Most recent commit in the release |
| `lastDeploy` | object \| null | Most recent deploy of the release |
| `authors` | array | Authors of the release's commits |
| `owner` | object \| null | Release owner |
| `projects` | array | Projects in the release |
| `projects[].healthData` | object \| null | Release health data for the project. Only included when health data is requested |
| `projects[].dateReleased` | string \| null | When the release was released in the project (ISO 8601) |
| `projects[].dateCreated` | string \| null | When the release was created (ISO 8601) |
| `projects[].dateStarted` | string \| null | When work on the release started (ISO 8601) |
| `projects[].id` | number | ID of the project |
| `projects[].slug` | string | Slug of the project |
| `projects[].name` | string | Name of the project |
| `projects[].platform` | string \| null | Platform of the project |
| `projects[].platforms` | array \| null | Platforms of the project |
| `projects[].hasHealthData` | boolean | Whether the release has session data in the project |
| `projects[].newGroups` | number | Number of new issues first seen in the release in the project |
| `adoptionStages` | object \| null | Adoption stage of the release in each project, keyed by project slug |
| `dryRun` | boolean | True when --dry-run made no change |
| `org` | string | Organization slug (--dry-run) |

**Examples:**

```bash
# Restore a previously archived release
sentry release restore 1.0.0

# Restore a release in an explicit organization
sentry release restore my-org/1.0.0

# Preview without restoring
sentry release restore 1.0.0 --dry-run
```

### `sentry release deploy <org/version> <environment> [<name>]`

Create a deploy for a release

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version |
| `<environment>` | Deploy environment (e.g. production) |
| `[<name>]` | Optional deploy name (quote multi-word names, e.g. "Deploy #42") |

**Flags:**
- `--url <value> - URL for the deploy`
- `--started <value> - Deploy start time (ISO 8601 or Unix timestamp)`
- `--finished <value> - Deploy finish time (ISO 8601 or Unix timestamp)`
- `-t, --time <value> - Deploy duration in seconds (sets started = now - time, finished = now)`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | The ID of the deploy |
| `environment` | string | The environment name |
| `name` | string \| null | The optional name of the deploy |
| `url` | string \| null | The optional URL that points to the deploy |
| `dateStarted` | string \| null | Start date (ISO 8601) |
| `dateFinished` | string | Finish date (ISO 8601) |
| `dryRun` | boolean | True when --dry-run made no change |
| `version` | string | Release version (--dry-run) |

**Examples:**

```bash
# Create a deploy
sentry release deploy 1.0.0 production

# Create a named deploy in an explicit organization
sentry release deploy my-org/1.0.0 staging "Deploy #42"

# Attach a deploy URL
sentry release deploy 1.0.0 production --url https://example.com

# Record a deploy duration in seconds
sentry release deploy 1.0.0 production --time 120

# Preview without creating
sentry release deploy 1.0.0 production --dry-run
```

### `sentry release deploys <org/version>`

List deploys for a release

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | The ID of the deploy |
| `environment` | string | The environment name |
| `name` | string \| null | The optional name of the deploy |
| `url` | string \| null | The optional URL that points to the deploy |
| `dateStarted` | string \| null | Start date (ISO 8601) |
| `dateFinished` | string | Finish date (ISO 8601) |

**Examples:**

```bash
# List deploys for a release
sentry release deploys 1.0.0

# List deploys for a release in an explicit organization
sentry release deploys my-org/1.0.0

# Output as JSON
sentry release deploys 1.0.0 --json
```

### `sentry release commits <org/version>`

List commits in a release

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version |

**Flags:**
- `-n, --limit <value> - Maximum number of commits to list - (default: "25")`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Commit SHA |
| `message` | string \| null | Commit message |
| `dateCreated` | string | When the commit was made (ISO 8601) |
| `author` | object | Commit author, or an empty object when unknown |
| `repository` | object | Repository the commit belongs to |
| `pullRequest` | object \| null | Pull request the commit belongs to |
| `releases` | array | Releases that contain the commit |
| `releases[].version` | string | Version of the release |
| `releases[].shortVersion` | string | Short version of the release |
| `releases[].ref` | string \| null | Commit ref of the release |
| `releases[].url` | string \| null | URL of the release |
| `releases[].dateReleased` | string \| null | When the release was released (ISO 8601) |
| `releases[].dateCreated` | string | When the release was created (ISO 8601) |

**Examples:**

```bash
# List commits in a release
sentry release commits 1.0.0

# List commits in a release in an explicit organization
sentry release commits my-org/1.0.0

# Fetch the next page
sentry release commits my-org/1.0.0 -c next

# Output as JSON
sentry release commits 1.0.0 --json
```

### `sentry release set-commits <org/version>`

Set commits for a release

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/version>` | [&lt;org&gt;/]&lt;version&gt; - Release version |

**Flags:**
- `--auto - Auto-discover commits via repository integration (needs a git checkout or CI repository variables)`
- `--local - Read commits from local git history`
- `--clear - Clear all commits from the release`
- `--commit <value> - Explicit commit as REPO@SHA or REPO@PREV..SHA (comma-separated)`
- `--path <value> - Filter commits to these paths (comma-separated). Implies --local.`
- `--from <value> - Read the local range <ref>..HEAD (e.g. previous release tag). Implies --local.`
- `--initial-depth <value> - Number of commits to read with --local - (default: "20")`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | number | Release ID |
| `version` | string | Release version |
| `shortVersion` | string | Shortened release version |
| `versionInfo` | object \| null | Parsed version information |
| `status` | string | Release status |
| `ref` | string \| null | Version control reference, such as a commit SHA or tag |
| `url` | string \| null | Release URL |
| `dateCreated` | string \| null | When the release was created (ISO 8601) |
| `dateReleased` | string \| null | When the release went live (ISO 8601) |
| `firstEvent` | string \| null | When the release received its first event (ISO 8601) |
| `lastEvent` | string \| null | When the release received its most recent event (ISO 8601) |
| `newGroups` | number | Number of new issues first seen in the release |
| `commitCount` | number | Number of commits in the release |
| `deployCount` | number | Number of deploys of the release |
| `lastCommit` | object \| null | Most recent commit in the release |
| `lastDeploy` | object \| null | Most recent deploy of the release |
| `authors` | array | Authors of the release's commits |
| `owner` | object \| null | Release owner |
| `projects` | array | Projects in the release |
| `projects[].healthData` | object \| null | Release health data for the project. Only included when health data is requested |
| `projects[].dateReleased` | string \| null | When the release was released in the project (ISO 8601) |
| `projects[].dateCreated` | string \| null | When the release was created (ISO 8601) |
| `projects[].dateStarted` | string \| null | When work on the release started (ISO 8601) |
| `projects[].id` | number | ID of the project |
| `projects[].slug` | string | Slug of the project |
| `projects[].name` | string | Name of the project |
| `projects[].platform` | string \| null | Platform of the project |
| `projects[].platforms` | array \| null | Platforms of the project |
| `projects[].hasHealthData` | boolean | Whether the release has session data in the project |
| `projects[].newGroups` | number | Number of new issues first seen in the release in the project |
| `adoptionStages` | object \| null | Adoption stage of the release in each project, keyed by project slug |

**Examples:**

```bash
# Associate commits using the repository integration
sentry release set-commits 1.0.0 --auto

# Set commits from local git history
sentry release set-commits my-org/1.0.0 --local

# Read up to 50 local commits
sentry release set-commits 1.0.0 --local --initial-depth 50

# Only include commits that touch specific paths
sentry release set-commits 1.0.0 --path apps/mobile,packages/shared-ui

# Read local commits since a previous release tag
sentry release set-commits 1.0.0 --from v0.9.0

# Set an explicit commit range
sentry release set-commits 1.0.0 --commit owner/repo@abc123..def456

# Clear the release's commits
sentry release set-commits 1.0.0 --clear
```

### `sentry release propose-version`

Propose a release version

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `version` | string | Proposed release version |
| `source` | string | Where it came from: an environment variable, or git |

**Examples:**

```bash
# Propose a version from git HEAD
sentry release propose-version

# Output as JSON
sentry release propose-version --json

# Create a release named after the proposed version
sentry release create "$(sentry release propose-version --json | jq -r .version)"
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
