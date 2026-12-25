---
name: sentry-cli-issue
version: 4.10.0-dev.0
description: Manage Sentry issues
requires:
  bins: ["sentry"]
  auth: true
---

# Issue Commands

Manage Sentry issues

### `sentry issue list [<org/project>]`

List issues in a project

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-q, --query <value> - Search query (Sentry syntax, implicit AND; same-key OR becomes an in-list)`
- `-n, --limit <value> - Maximum number of issues to list - (default: "25")`
- `-s, --sort <value> - Sort by: recommended, date, new, freq, user (default: recommended on sentry.io, else date)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "90d")`
- `-c, --cursor <value> - Pagination cursor (use "next" for next page, "prev" for previous)`
- `--compact - Single-line rows for compact output (auto-detects if omitted)`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Numeric issue ID |
| `shortId` | string | Human-readable short ID (e.g. PROJ-ABC) |
| `title` | string | Issue title |
| `culprit` | string \| null | Function or module where the issue occurs |
| `count` | string | Total number of events in the issue |
| `userCount` | number | Number of users affected by the issue |
| `firstSeen` | string \| null | When the issue was first seen (ISO 8601) |
| `lastSeen` | string \| null | When the issue was last seen (ISO 8601) |
| `level` | string | Severity level of the issue |
| `status` | string | Issue status |
| `permalink` | string | URL of the issue in Sentry |
| `project` | object | Project the issue belongs to |
| `metadata` | object | Issue metadata |
| `assignedTo` | object \| null | User or team the issue is assigned to |
| `priority` | string | Triage priority |
| `platform` | string | Platform |
| `substatus` | string \| null | Issue substatus |
| `isUnhandled` | boolean | Whether the issue is unhandled |
| `seerFixabilityScore` | number \| null | Seer AI fixability score (0-1) |

**Examples:**

```bash
# List issues (project auto-detected)
sentry issue list

# List issues in a specific project
sentry issue list my-org/frontend

# Several projects in the same organization
sentry issue list my-org/frontend,backend,worker

# All projects in an organization
sentry issue list my-org/

# Search for a project across organizations
sentry issue list frontend

# Errors in a Sentry Local session, grouped (no login)
sentry issue list @local/web

# Show only unresolved issues
sentry issue list my-org/frontend --query "is:unresolved"

# Sort by frequency
sentry issue list my-org/frontend --sort freq --limit 20

# Sort by Sentry's recommended relevance ranking
sentry issue list my-org/frontend --sort recommended

# Multiple filters (space-separated terms are combined with AND)
sentry issue list --query "is:unresolved level:error assigned:me"

# Negation and wildcards
sentry issue list --query "!browser:Chrome message:*timeout*"

# Match multiple values for one key
sentry issue list --query "browser:[Chrome,Firefox]"
```

### `sentry issue events <issue>`

List events for a specific issue

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue>` | Issue: @latest, @most_frequent, &lt;org&gt;/ID, &lt;org&gt;/&lt;project&gt;#ID, &lt;project&gt;-suffix, ID, suffix, or quoted search text |

**Flags:**
- `-n, --limit <value> - Number of events (1-1000) - (default: "25")`
- `-q, --query <value> - Search query (Sentry search syntax)`
- `--full - Include full event body (stacktraces)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "7d")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Internal event ID |
| `event.type` | string | Event type (error, default, transaction) |
| `groupID` | string \| null | ID of the issue the event belongs to |
| `eventID` | string | UUID-format event ID |
| `projectID` | string | ID of the project the event belongs to |
| `message` | string | Event message |
| `title` | string | Event title |
| `location` | string \| null | Source location of the event, such as a file and line |
| `culprit` | string \| null | Function or module that caused the event |
| `user` | object \| null | User context of the event |
| `tags` | array | Tags attached to the event |
| `tags[].query` | string | Search query that matches this tag's user, such as user.email:"user@example.com". Only set for user tags |
| `tags[].key` | string | Tag key |
| `tags[].value` | string \| null | Tag value, or null when ingestion rejected it (`_meta.tags` holds why) |
| `platform` | string \| null | Platform of the event, such as python or javascript |
| `dateCreated` | string | When the event occurred (ISO 8601) |
| `crashFile` | string \| null | Crash report attachment of the event, if any |
| `metadata` | object | Event metadata |

**Examples:**

```bash
# List recent events for an issue
sentry issue events FRONT-ABC

# List events for the most recent issue
sentry issue events @latest --limit 50

# List the events of an issue in Sentry Local (no login)
sentry issue events @local/123456789012

# Filter events by search query
sentry issue events FRONT-ABC --query "browser:Chrome"

# Show full event details
sentry issue events FRONT-ABC --full

# Limit results and filter by time period
sentry issue events FRONT-ABC --limit 50 --period 24h

# Fetch the next page
sentry issue events FRONT-ABC -c next

# Output as JSON
sentry issue events FRONT-ABC --json
```

### `sentry issue tags <issue> <key>`

Show the top values of an issue tag

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue>` | Issue: @latest, @most_frequent, &lt;org&gt;/ID, &lt;org&gt;/&lt;project&gt;#ID, &lt;project&gt;-suffix, ID, suffix, or quoted search text |
| `<key>` | Tag key, e.g. release, server_name, browser.name |

**Flags:**
- `-e, --environment <value> - Filter to one environment (default: all environments)`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `uniqueValues` | number \| null | Number of distinct values seen for the tag key |
| `totalValues` | number \| null | Total retained events, including missing tag values; not a lifetime count |
| `topValues` | array \| null | Up to 9 values ordered by count, with nullable counts and first/last seen timestamps |
| `topValues[].query` | string \| null | Search query that matches events with the tag value. Only set for the user tag |
| `topValues[].key` | string | Tag key, with the `sentry:` prefix removed from built-in keys |
| `topValues[].name` | string \| null | Display label of the tag value. For the user tag, the `id:`, `email:`, `username:` or `ip:` prefix is removed |
| `topValues[].value` | string \| null | Tag value |
| `topValues[].count` | number \| null | Number of events with the tag value. Null for an empty value |
| `topValues[].lastSeen` | string \| null | When the tag value was last seen (ISO 8601). Null for an empty value |
| `topValues[].firstSeen` | string \| null | When the tag value was first seen (ISO 8601). Null for an empty value |
| `key` | string | Tag key, with the `sentry:` prefix removed from built-in keys |
| `name` | string | Display label of the tag key |

**Examples:**

```bash
# Show which releases concentrate an issue's events
sentry issue tags my-org/FRONT-ABC release

# Inspect server distribution for the latest issue in production
sentry issue tags @latest server_name --environment production

# Get browser counts and timestamps as JSON
sentry issue tags FRONT-ABC browser.name --json

# Select the aggregate fields for a release distribution
sentry issue tags FRONT-ABC release --json --fields key,totalValues,topValues
```

### `sentry issue activity <issue>`

Show the activity feed and comments of an issue

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue>` | Issue: @latest, @most_frequent, &lt;org&gt;/ID, &lt;org&gt;/&lt;project&gt;#ID, &lt;project&gt;-suffix, ID, suffix, or quoted search text |

**Flags:**
- `-n, --limit <value> - Number of entries (1-100) - (default: "25")`
- `--comments - List only the comments on the issue`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `issueId` | string | Numeric issue ID |
| `shortId` | string | Issue short ID |
| `permalink` | string \| null | Issue URL |
| `activity` | array | Entries, newest first. Each has id, type, author, dateCreated, commentId, and text, plus the fields its type sets: assignee, version, ignore, commit, pullRequest, pullRequestUrls, unmerge, externalIssue, age, or afterDays. Only comments (type note) with --comments |
| `activity[].id` | string | Activity ID |
| `activity[].type` | string | Activity type, such as note, set_resolved, or assigned |
| `activity[].author` | string | Who did it, with the channel such as (via Sentry CLI); system for Sentry itself |
| `activity[].dateCreated` | string \| null | When it happened (ISO 8601) |
| `activity[].commentId` | string \| null | Comment ID, when it differs from the activity ID |
| `activity[].text` | string \| null | Comment text, or the reason, message, or summary of the activity |
| `activity[].assignee` | object |  |
| `activity[].version` | string | Release the issue was resolved or regressed in |
| `activity[].ignore` | object | Archive condition |
| `activity[].commit` | object \| null | Linked commit; null when it was deleted |
| `activity[].pullRequest` | object \| null | Linked pull request; null when it was deleted |
| `activity[].pullRequestUrls` | array | Pull requests Seer opened |
| `activity[].unmerge` | object |  |
| `activity[].externalIssue` | object | Issue created in an external tracker |
| `activity[].age` | number | Hours without events before Sentry auto-resolved the issue |
| `activity[].afterDays` | number | Days after which Sentry marked the issue ongoing |

**Examples:**

```bash
# Show the recent activity of an issue
sentry issue activity CLI-G5

# Show only the comments
sentry issue activity CLI-G5 --comments

# Show more entries, as JSON
sentry issue activity CLI-G5 --limit 100 --json
```

### `sentry issue related <issue>`

Find issues related to an issue

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue>` | Issue: @latest, @most_frequent, &lt;org&gt;/ID, &lt;org&gt;/&lt;project&gt;#ID, &lt;project&gt;-suffix, ID, suffix, or quoted search text |

**Flags:**
- `--type <value>... - Look only for these relation types, repeatable or comma-separated: similar_stacktrace, same_trace, contributing, same_title, same_supergroup`
- `-n, --limit <value> - Most issues to find for each relation type (1-100) - (default: "10")`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `issueId` | string | Numeric issue ID |
| `shortId` | string | Issue short ID |
| `permalink` | string \| null | Issue URL |
| `relatedIssues` | array | Related issues, those related in more ways first |
| `relatedIssues[].id` | string | Numeric issue ID |
| `relatedIssues[].shortId` | string | Human-readable short ID (e.g. PROJ-ABC) |
| `relatedIssues[].title` | string | Issue title |
| `relatedIssues[].culprit` | string \| null | Function or module where the issue occurs |
| `relatedIssues[].count` | string | Total number of events in the issue |
| `relatedIssues[].userCount` | number | Number of users affected by the issue |
| `relatedIssues[].firstSeen` | string \| null | When the issue was first seen (ISO 8601) |
| `relatedIssues[].lastSeen` | string \| null | When the issue was last seen (ISO 8601) |
| `relatedIssues[].level` | string | Severity level of the issue |
| `relatedIssues[].status` | string | Issue status |
| `relatedIssues[].permalink` | string | URL of the issue in Sentry |
| `relatedIssues[].project` | object | Project the issue belongs to |
| `relatedIssues[].metadata` | object | Issue metadata |
| `relatedIssues[].assignedTo` | object \| null | User or team the issue is assigned to |
| `relatedIssues[].priority` | string | Triage priority |
| `relatedIssues[].platform` | string | Platform |
| `relatedIssues[].substatus` | string \| null | Issue substatus |
| `relatedIssues[].isUnhandled` | boolean | Whether the issue is unhandled |
| `relatedIssues[].seerFixabilityScore` | number \| null | Seer AI fixability score (0-1) |
| `relatedIssues[].relations` | array | How the issue is related, one entry per type |
| `relatedIssues[].relations[].type` | string | Relation type |
| `relatedIssues[].relations[].score` | number | How similar the stack traces are, from 0 to 1. Only for similar_stacktrace |
| `relationTypes` | array | Whether each requested relation type ran |
| `relationTypes[].type` | string | Relation type |
| `relationTypes[].status` | string | ok: it ran. not_applicable: it doesn't apply to this issue. unavailable: it failed |
| `relationTypes[].detail` | string | Why the type didn't run |

**Examples:**

```bash
# Find the issues related to an issue
sentry issue related CLI-G5

# Find only likely duplicates
sentry issue related CLI-G5 --type similar_stacktrace,same_title

# Output as JSON
sentry issue related CLI-G5 --json
```

### `sentry issue user-reports <issue>`

List the feedback users left on an issue's events

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue>` | Issue: @latest, @most_frequent, &lt;org&gt;/ID, &lt;org&gt;/&lt;project&gt;#ID, &lt;project&gt;-suffix, ID, suffix, or quoted search text |

**Flags:**
- `-n, --limit <value> - Number of reports (1-100) - (default: "25")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | User report ID |
| `eventId` | string \| null | ID of the event the report is attached to |
| `name` | string \| null | Name the reporter entered, or the event user's; null when Sentry only has an email or username |
| `email` | string \| null | Email on the report, or the event user's |
| `comments` | string | What the user said happened |
| `dateCreated` | string \| null | When the report was sent (ISO 8601) |
| `user` | object \| null | The user on the linked event; null when it has none |

**Examples:**

```bash
# List the user reports on an issue
sentry issue user-reports CLI-G5

# Fetch the next page
sentry issue user-reports CLI-G5 -c next

# Output as JSON
sentry issue user-reports CLI-G5 --json
```

### `sentry issue explain <issue...>`

Analyze one or more issues using Seer AI

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue...>` | One or more issue IDs, or quoted search text |

**Flags:**
- `-f, --force - Force new analysis even if one exists`
- `--instruction <value> - Extra guidance for Seer, sent with the step this command starts`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `issue` | string | The issue as given on the command line |
| `org` | string | Organization slug |
| `issueId` | string | Numeric issue ID |
| `rootCauses` | array | Root causes Seer found |
| `rootCauses[].id` | number |  |
| `rootCauses[].description` | string |  |
| `rootCauses[].cause` | string |  |
| `rootCauses[].relevant_repos` | array |  |
| `rootCauses[].reproduction_urls` | array |  |
| `rootCauses[].root_cause_reproduction` | array |  |
| `rootCauses[].root_cause_reproduction[].title` | string |  |
| `rootCauses[].root_cause_reproduction[].code_snippet_and_analysis` | string |  |
| `rootCauses[].root_cause_reproduction[].is_most_important_event` | boolean |  |
| `rootCauses[].root_cause_reproduction[].relevant_code_file` | object |  |
| `rootCauses[].root_cause_reproduction[].timeline_item_type` | string |  |

**Examples:**

```bash
# Analyze the root cause of an issue (may take a few minutes for new issues)
sentry issue explain 123456789

# Explain the most recent issue
sentry issue explain @latest

# Explain the most frequently occurring issue
sentry issue explain @most_frequent

# Use a short ID with an organization prefix
sentry issue explain my-org/MYPROJECT-ABC

# Analyze multiple issues in one invocation
sentry issue explain FRONT-ABC BACK-2

# Force a fresh analysis
sentry issue explain 123456789 --force

# Start a fresh analysis with extra guidance for Seer
sentry issue explain 123456789 --force --instruction "Focus on the payment retry path"

# Output root causes as JSON
sentry issue explain 123456789 --json
```

### `sentry issue plan <issue>`

Generate a solution plan using Seer AI

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue>` | Issue: @latest, @most_frequent, &lt;org&gt;/ID, &lt;org&gt;/&lt;project&gt;#ID, &lt;project&gt;-suffix, ID, suffix, or quoted search text |

**Flags:**
- `-f, --force - Force new plan even if one exists`
- `--instruction <value> - Extra guidance for Seer, sent with the step this command starts`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `run_id` | string \| number | Seer run ID |
| `status` | string | Seer run status |
| `solution` | unknown \| null | Seer's fix plan; null when it has none |
| `no_solution_context` | object | Why there is no plan; only when solution is null |
| `code_changes` | array | Code changes of the run, when it made any |
| `pull_requests` | array | Pull requests the run opened |
| `stop` | unknown | Where and why the run stopped, when it stopped early |

**Examples:**

```bash
# Generate a fix plan (runs explain first if needed)
sentry issue plan 123456789

# Generate a fix plan for the most recent issue
sentry issue plan @latest

# Use a short ID with an organization prefix
sentry issue plan my-org/MYPROJECT-ABC

# Force a fresh plan even if one already exists
sentry issue plan 123456789 --force

# Create a new plan with extra guidance for Seer
sentry issue plan 123456789 --force --instruction "Keep the public API unchanged"
```

### `sentry issue view <issue...>`

View details of one or more issues

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue...>` | One or more issue IDs, or quoted search text |

**Flags:**
- `-w, --web - Open in browser`
- `--force - Allow --web to open more than 5 issues`
- `--spans <value> - Span tree depth limit (number, "all" for unlimited, "no" to disable) - (default: "3")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Numeric issue ID |
| `shortId` | string | Human-readable short ID (e.g. PROJ-ABC) |
| `title` | string | Issue title |
| `culprit` | string \| null | Function or module where the issue occurs |
| `count` | string | Total number of events in the issue |
| `userCount` | number | Number of users affected by the issue |
| `firstSeen` | string \| null | When the issue was first seen (ISO 8601) |
| `lastSeen` | string \| null | When the issue was last seen (ISO 8601) |
| `level` | string | Severity level of the issue |
| `status` | string | Issue status |
| `permalink` | string | URL of the issue in Sentry |
| `project` | object | Project the issue belongs to |
| `metadata` | object | Issue metadata |
| `assignedTo` | object \| null | User or team the issue is assigned to |
| `priority` | string | Triage priority |
| `platform` | string | Platform |
| `substatus` | string \| null | Issue substatus |
| `isUnhandled` | boolean | Whether the issue is unhandled |
| `seerFixabilityScore` | number \| null | Seer AI fixability score (0-1) |
| `event` | unknown \| null | Latest event for the issue (full detail). Select named fields with `--fields event.id,event.title` to avoid pulling the whole payload; the `request` entry may include live session data. |
| `org` | string \| null | Organization slug |
| `replayIds` | array | Related Session Replay IDs |
| `trace` | object \| null | Trace context from the latest event's span tree |
| `seer` | object \| null | The issue's existing Seer analysis; null when it has none. Fetched only when --fields names it, and never starts a run |
| `externalIssues` | array | Tickets linked through Sentry Apps. Fetched only when --fields names it |
| `externalIssues[].serviceType` | string | Sentry App slug |
| `externalIssues[].displayName` | string |  |
| `externalIssues[].webUrl` | string |  |

**Examples:**

```bash
# View an issue
sentry issue view FRONT-ABC

# View the most recent issue
sentry issue view @latest

# View the most recent issue in Sentry Local (no login)
sentry issue view @local/@latest

# Find the one issue whose title or message matches the text
sentry issue view "Network request failed"

# View several issues (space-separated, not commas)
sentry issue view FRONT-ABC BACK-2

# Select an organization explicitly
sentry issue view my-org/FRONT-ABC

# Use a GitHub-style identifier (the "#" replaces the final slash)
sentry issue view my-org/my-project#FRONT-ABC

# Open issues in the browser (up to 5 tabs by default)
sentry issue view FRONT-ABC BACK-2 -w

# Allow more than 5 browser tabs
sentry issue view FRONT-ABC BACK-2 API-3 WEB-4 IOS-5 OPS-6 -w --force

# Get the issue's existing Seer root cause as JSON
sentry issue view FRONT-ABC --json --fields shortId,seer

# Full JSON (issue fields + latest event + trace/replay context)
sentry issue view FRONT-ABC --json

# Select top-level fields to keep output small
sentry issue view FRONT-ABC --json --fields shortId,title,culprit,count,userCount,permalink

# Select fields from the latest event instead of the whole event
sentry issue view FRONT-ABC --json --fields event.id,event.title,event.dateCreated

# Extract the request URL and method from the latest event
sentry issue view FRONT-ABC --json | jq '.event.entries[] | select(.type == "request") | .data | {url, method}'

# Extract the exception type and value from the latest event
sentry issue view FRONT-ABC --json | jq '.event.entries[] | select(.type == "exception") | .data.values[0] | {type, value}'
```

### `sentry issue resolve <issue...>`

Mark one or more issues as resolved

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue...>` | One or more issue IDs, or quoted search text |

**Flags:**
- `-i, --in <value> - Resolve in a release, next release, or commit ('<version>' | '@next' | '@commit' | '@commit:<repo>@<sha>')`
- `--reason <value> - Comment to post on the activity of each issue that changed`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Numeric issue ID |
| `shortId` | string | Human-readable short ID (e.g. PROJ-ABC) |
| `title` | string | Issue title |
| `culprit` | string \| null | Function or module where the issue occurs |
| `count` | string | Total number of events in the issue |
| `userCount` | number | Number of users affected by the issue |
| `firstSeen` | string \| null | When the issue was first seen (ISO 8601) |
| `lastSeen` | string \| null | When the issue was last seen (ISO 8601) |
| `level` | string | Severity level of the issue |
| `status` | string | Issue status |
| `permalink` | string | URL of the issue in Sentry |
| `project` | object | Project the issue belongs to |
| `metadata` | object | Issue metadata |
| `assignedTo` | object \| null | User or team the issue is assigned to |
| `priority` | string | Triage priority |
| `platform` | string | Platform |
| `substatus` | string \| null | Issue substatus |
| `isUnhandled` | boolean | Whether the issue is unhandled |
| `seerFixabilityScore` | number \| null | Seer AI fixability score (0-1) |
| `reasonComment` | object | The --reason comment on the issue; omitted without --reason |
| `resolved_in` | unknown | What --in resolved it in: inRelease, inNextRelease, or inCommit; omitted when resolved now |

**Examples:**

```bash
# Resolve immediately (no regression tracking)
sentry issue resolve CLI-G5

# Resolve in a specific release (newer releases flag regressions)
sentry issue resolve CLI-G5 --in 0.26.1

# Monorepo-style release versions work too
sentry issue resolve CLI-G5 --in spotlight@1.2.3

# Resolve in the next release
sentry issue resolve CLI-G5 --in @next

# Resolve in the current git HEAD (auto-detects the Sentry repo from your origin remote)
sentry issue resolve CLI-G5 --in @commit

# Resolve in an explicit commit and repo (no git inspection)
sentry issue resolve CLI-G5 --in @commit:getsentry/cli@abc123def

# Resolve several issues in the same release
sentry issue resolve CLI-G5 CLI-G6 CLI-G7 --in 0.26.1

# Resolve an issue in an explicit organization
sentry issue resolve my-org/CLI-G5

# Resolve and say why in a comment on the issue
sentry issue resolve CLI-G5 --reason "Fixed by the retry change in #123"
```

### `sentry issue unresolve <issue...>`

Reopen one or more resolved issues

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue...>` | One or more issue IDs, or quoted search text |

**Flags:**
- `--reason <value> - Comment to post on the activity of each issue that changed`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Numeric issue ID |
| `shortId` | string | Human-readable short ID (e.g. PROJ-ABC) |
| `title` | string | Issue title |
| `culprit` | string \| null | Function or module where the issue occurs |
| `count` | string | Total number of events in the issue |
| `userCount` | number | Number of users affected by the issue |
| `firstSeen` | string \| null | When the issue was first seen (ISO 8601) |
| `lastSeen` | string \| null | When the issue was last seen (ISO 8601) |
| `level` | string | Severity level of the issue |
| `status` | string | Issue status |
| `permalink` | string | URL of the issue in Sentry |
| `project` | object | Project the issue belongs to |
| `metadata` | object | Issue metadata |
| `assignedTo` | object \| null | User or team the issue is assigned to |
| `priority` | string | Triage priority |
| `platform` | string | Platform |
| `substatus` | string \| null | Issue substatus |
| `isUnhandled` | boolean | Whether the issue is unhandled |
| `seerFixabilityScore` | number \| null | Seer AI fixability score (0-1) |
| `reasonComment` | object | The --reason comment on the issue; omitted without --reason |

**Examples:**

```bash
# Reopen a resolved issue
sentry issue unresolve CLI-G5

# Reopen several issues
sentry issue unresolve CLI-G5 CLI-G6 CLI-G7

# `reopen` is an alias for `unresolve`
sentry issue reopen CLI-G5

# Reopen an issue in an explicit organization
sentry issue unresolve my-org/CLI-G5

# Reopen and say why in a comment on the issue
sentry issue reopen CLI-G5 --reason "Still happening on 2.4.0"
```

### `sentry issue archive <issue...>`

Archive (ignore) one or more issues

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue...>` | One or more issue IDs, or quoted search text |

**Flags:**
- `-u, --until <value> - Condition for unarchival: forever, auto (or escalating), 30m, 10x, 10u, 10x/5m, etc.`
- `--reason <value> - Comment to post on the activity of each issue that changed`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Numeric issue ID |
| `shortId` | string | Human-readable short ID (e.g. PROJ-ABC) |
| `title` | string | Issue title |
| `culprit` | string \| null | Function or module where the issue occurs |
| `count` | string | Total number of events in the issue |
| `userCount` | number | Number of users affected by the issue |
| `firstSeen` | string \| null | When the issue was first seen (ISO 8601) |
| `lastSeen` | string \| null | When the issue was last seen (ISO 8601) |
| `level` | string | Severity level of the issue |
| `status` | string | Issue status |
| `permalink` | string | URL of the issue in Sentry |
| `project` | object | Project the issue belongs to |
| `metadata` | object | Issue metadata |
| `assignedTo` | object \| null | User or team the issue is assigned to |
| `priority` | string | Triage priority |
| `platform` | string | Platform |
| `substatus` | string \| null | Issue substatus |
| `isUnhandled` | boolean | Whether the issue is unhandled |
| `seerFixabilityScore` | number \| null | Seer AI fixability score (0-1) |
| `reasonComment` | object | The --reason comment on the issue; omitted without --reason |

**Examples:**

```bash
# Archive forever (fully silenced)
sentry issue archive CLI-G5

# Unarchive when Sentry detects a spike in event frequency
sentry issue archive CLI-G5 --until auto

# Archive several issues until they escalate
sentry issue archive CLI-G5 CLI-G6 CLI-G7 --until escalating

# Archive for 1 hour
sentry issue archive CLI-G5 --until 1h

# Archive for 7 days
sentry issue archive CLI-G5 --until 7d

# Archive until a specific date
sentry issue archive CLI-G5 --until 2026-12-31

# Unarchive after 100 more events
sentry issue archive CLI-G5 --until 100x

# Unarchive after 10 more users are affected
sentry issue archive CLI-G5 --until 10u

# Unarchive after 100 events within 1 hour
sentry issue archive CLI-G5 --until 100x/1h

# Unarchive after 10 users within 1 day
sentry issue archive CLI-G5 --until 10u/1d

# Use the verbose condition form
sentry issue archive CLI-G5 --until 10events/2hours

# `ignore` is an alias for `archive`
sentry issue ignore CLI-G5 --until auto

# Archive and say why in a comment on the issue
sentry issue archive CLI-G5 --reason "Expected during the migration"
```

### `sentry issue assign <issue...> <assignee>`

Assign one or more issues to a user or team

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue...> <assignee>` | One or more issue IDs, or quoted search text, then the assignee: @me, a username or email, user:&lt;id&gt;, team:&lt;id&gt;, or team:&lt;name&gt; |

**Flags:**
- `--reason <value> - Comment to post on the activity of each issue that changed`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Numeric issue ID |
| `shortId` | string | Human-readable short ID (e.g. PROJ-ABC) |
| `title` | string | Issue title |
| `culprit` | string \| null | Function or module where the issue occurs |
| `count` | string | Total number of events in the issue |
| `userCount` | number | Number of users affected by the issue |
| `firstSeen` | string \| null | When the issue was first seen (ISO 8601) |
| `lastSeen` | string \| null | When the issue was last seen (ISO 8601) |
| `level` | string | Severity level of the issue |
| `status` | string | Issue status |
| `permalink` | string | URL of the issue in Sentry |
| `project` | object | Project the issue belongs to |
| `metadata` | object | Issue metadata |
| `assignedTo` | object \| null | User or team the issue is assigned to |
| `priority` | string | Triage priority |
| `platform` | string | Platform |
| `substatus` | string \| null | Issue substatus |
| `isUnhandled` | boolean | Whether the issue is unhandled |
| `seerFixabilityScore` | number \| null | Seer AI fixability score (0-1) |
| `reasonComment` | object | The --reason comment on the issue; omitted without --reason |

**Examples:**

```bash
# Assign an issue to yourself
sentry issue assign CLI-G5 @me

# Assign several issues to a teammate by email
sentry issue assign CLI-G5 CLI-G6 jane@example.com

# Assign an issue to a team
sentry issue assign CLI-G5 team:123

# Assign and say why in a comment on the issue
sentry issue assign CLI-G5 @me --reason "Taking this one during on-call"
```

### `sentry issue unassign <issue...>`

Clear the assignee of one or more issues

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue...>` | One or more issue IDs, or quoted search text |

**Flags:**
- `--reason <value> - Comment to post on the activity of each issue that changed`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Numeric issue ID |
| `shortId` | string | Human-readable short ID (e.g. PROJ-ABC) |
| `title` | string | Issue title |
| `culprit` | string \| null | Function or module where the issue occurs |
| `count` | string | Total number of events in the issue |
| `userCount` | number | Number of users affected by the issue |
| `firstSeen` | string \| null | When the issue was first seen (ISO 8601) |
| `lastSeen` | string \| null | When the issue was last seen (ISO 8601) |
| `level` | string | Severity level of the issue |
| `status` | string | Issue status |
| `permalink` | string | URL of the issue in Sentry |
| `project` | object | Project the issue belongs to |
| `metadata` | object | Issue metadata |
| `assignedTo` | object \| null | User or team the issue is assigned to |
| `priority` | string | Triage priority |
| `platform` | string | Platform |
| `substatus` | string \| null | Issue substatus |
| `isUnhandled` | boolean | Whether the issue is unhandled |
| `seerFixabilityScore` | number \| null | Seer AI fixability score (0-1) |
| `reasonComment` | object | The --reason comment on the issue; omitted without --reason |

**Examples:**

```bash
# Unassign an issue
sentry issue unassign CLI-G5

# Unassign several issues
sentry issue unassign CLI-G5 CLI-G6
```

### `sentry issue prioritize <issue...> <priority>`

Set the priority of one or more issues

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue...> <priority>` | One or more issue IDs, or quoted search text, then the priority: high, medium, low |

**Flags:**
- `--reason <value> - Comment to post on the activity of each issue that changed`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Numeric issue ID |
| `shortId` | string | Human-readable short ID (e.g. PROJ-ABC) |
| `title` | string | Issue title |
| `culprit` | string \| null | Function or module where the issue occurs |
| `count` | string | Total number of events in the issue |
| `userCount` | number | Number of users affected by the issue |
| `firstSeen` | string \| null | When the issue was first seen (ISO 8601) |
| `lastSeen` | string \| null | When the issue was last seen (ISO 8601) |
| `level` | string | Severity level of the issue |
| `status` | string | Issue status |
| `permalink` | string | URL of the issue in Sentry |
| `project` | object | Project the issue belongs to |
| `metadata` | object | Issue metadata |
| `assignedTo` | object \| null | User or team the issue is assigned to |
| `priority` | string | Triage priority |
| `platform` | string | Platform |
| `substatus` | string \| null | Issue substatus |
| `isUnhandled` | boolean | Whether the issue is unhandled |
| `seerFixabilityScore` | number \| null | Seer AI fixability score (0-1) |
| `reasonComment` | object | The --reason comment on the issue; omitted without --reason |

**Examples:**

```bash
# Raise an issue to high priority
sentry issue prioritize CLI-G5 high

# Lower several issues
sentry issue prioritize CLI-G5 CLI-G6 low

# Set the priority and say why in a comment on the issue
sentry issue prioritize CLI-G5 high --reason "Blocks checkout"
```

### `sentry issue comment <issue> <text...>`

Add a comment to an issue

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue> <text...>` | An issue ID, or quoted search text, then the comment, posted as is |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `issueId` | string | Numeric issue ID |
| `shortId` | string | Issue short ID |
| `permalink` | string \| null | Issue URL |
| `note` | object | The posted note, in the issue's activity feed |

**Examples:**

```bash
# Record a finding on an issue
sentry issue comment CLI-G5 "Started after the 2.4.0 deploy"

# Comment on the most recent issue, without quotes
sentry issue comment @latest Looking into this

# Get the posted note as JSON
sentry issue comment CLI-G5 "Fixed in #123" --json
```

### `sentry issue merge <issue...>`

Merge 2+ issues into a single canonical group

**Destructive:** This command deletes data or makes changes that can't easily be undone. Confirm with the user before running it.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue...>` | Issue IDs or quoted search text to merge (2 or more required) |

**Flags:**
- `-i, --into <value> - Prefer this issue as the canonical parent (included in the merge if not already listed)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `parent` | object | The issue the others were merged into |
| `children` | array | The issues merged into the parent |
| `children[].shortId` | string | Short ID |
| `children[].id` | string | Numeric issue ID |

**Examples:**

```bash
# Let Sentry pick the parent (typically the largest by event count)
sentry issue merge CLI-K9 CLI-15H CLI-15N

# Pin the canonical parent explicitly
sentry issue merge CLI-K9 CLI-15H CLI-15N --into CLI-K9

# Use organization-qualified IDs
sentry issue merge my-org/CLI-K9 my-org/CLI-15H --into my-org/CLI-K9

# Use project-alias IDs
sentry issue merge cli-k9 cli-15h --into cli-k9
```

### `sentry issue link <issue> <url>`

Link an existing external issue

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue>` | Issue: @latest, @most_frequent, &lt;org&gt;/ID, &lt;org&gt;/&lt;project&gt;#ID, &lt;project&gt;-suffix, ID, suffix, or quoted search text |
| `<url>` | URL of an existing tracker issue or GitHub pull request |

**Flags:**
- `--integration <value> - Native integration ID, when multiple installations match`
- `--app <value> - Sentry App slug (automatically detected for Linear URLs)`
- `-n, --dry-run - Show what would happen without making changes`
- `--field <value>... - Additional Sentry App link form field (name=value, repeatable)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `issueId` | string | Numeric issue ID |
| `action` | string | The operation |
| `linked` | boolean | Whether the external issue is linked afterwards |
| `changed` | boolean | Whether this run changed the link |
| `dryRun` | boolean | True with --dry-run, when nothing was submitted |
| `externalIssue` | object | The external issue |

**Examples:**

```bash
# Link a GitHub issue
sentry issue link FRONT-123 https://github.com/example/app/issues/42

# Link a GitHub pull request
sentry issue link FRONT-123 https://github.com/example/app/pull/43

# Link a Jira issue in an explicit organization
sentry issue link my-org/FRONT-123 https://example.atlassian.net/browse/APP-42

# Link a Linear issue
sentry issue link FRONT-123 https://linear.app/example/issue/APP-42/fix-error

# Prepare the link without submitting it
sentry issue link my-org/FRONT-123 https://github.com/example/app/issues/42 --dry-run

# Output the result as JSON
sentry issue link my-org/FRONT-123 https://github.com/example/app/issues/42 --json
```

### `sentry issue unlink <issue> <url>`

Unlink an external issue

**Destructive:** This command deletes data or makes changes that can't easily be undone. Use `--dry-run` to preview the changes first. Confirm with the user before running it.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<issue>` | Issue: @latest, @most_frequent, &lt;org&gt;/ID, &lt;org&gt;/&lt;project&gt;#ID, &lt;project&gt;-suffix, ID, suffix, or quoted search text |
| `<url>` | URL of an existing tracker issue or GitHub pull request |

**Flags:**
- `--integration <value> - Native integration ID, when multiple installations match`
- `--app <value> - Sentry App slug (automatically detected for Linear URLs)`
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `issueId` | string | Numeric issue ID |
| `action` | string | The operation |
| `linked` | boolean | Whether the external issue is linked afterwards |
| `changed` | boolean | Whether this run changed the link |
| `dryRun` | boolean | True with --dry-run, when nothing was submitted |
| `externalIssue` | object | The external issue |

**Examples:**

```bash
# Unlink a GitHub issue (prompts for confirmation)
sentry issue unlink FRONT-123 https://github.com/example/app/issues/42

# Unlink a GitHub pull request without prompting
sentry issue unlink FRONT-123 https://github.com/example/app/pull/43 --yes

# Unlink a Jira issue in an explicit organization
sentry issue unlink my-org/FRONT-123 https://example.atlassian.net/browse/APP-42 --yes

# Check whether a link exists without removing it
sentry issue unlink FRONT-123 https://linear.app/example/issue/APP-42/fix-error --dry-run
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
