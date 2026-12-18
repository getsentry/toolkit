---
name: sentry-cli-alert
version: 4.9.0-dev.0
description: Manage Sentry alert rules
requires:
  bins: ["sentry"]
  auth: true
---

# Alert Commands

Manage Sentry alert rules

### `sentry alert issues list [<org/project>]`

List issue alert rules

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `-w, --web - Open in browser`
- `-n, --limit <value> - Maximum number of issue alert rules to list - (default: "25")`
- `-q, --query <value> - Filter rules by name`
- `-c, --cursor <value> - Pagination cursor (use "next" for next page, "prev" for previous)`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Alert rule ID |
| `name` | string | Alert rule name |
| `status` | string | Rule status (active, disabled) |
| `actionMatch` | string | How the conditions combine (all, any, none) |
| `conditions` | array | Trigger conditions |
| `actions` | array | Actions to run |
| `frequency` | number | Minutes between notifications for the same issue |
| `environment` | string \| null | Environment filter |
| `owner` | string \| null | Owner (user:ID or team:ID) |
| `projects` | array | Project slugs |
| `dateCreated` | string | When the rule was created |
| `detectorIds` | array | Detectors the workflow is attached to |

**Examples:**

```bash
# List issue alert rules (project auto-detected)
sentry alert issues list

# List issue alert rules for a project
sentry alert issues list my-org/my-project

# Filter rules by name
sentry alert issues list my-org/my-project --query "spike"

# List issue alert rules for all projects in an organization
sentry alert issues list my-org/

# Find a project across organizations
sentry alert issues list frontend
```

### `sentry alert issues view <org/project/rule-id-or-name>`

View an issue alert rule

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/project/rule-id-or-name>` | Issue alert rule ID or name |

**Flags:**
- `-w, --web - Open issue alert rules page in browser`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Alert rule ID |
| `name` | string | Alert rule name |
| `status` | string | Rule status (active, disabled) |
| `actionMatch` | string | How the conditions combine (all, any, none) |
| `conditions` | array | Trigger conditions |
| `actions` | array | Actions to run |
| `frequency` | number | Minutes between notifications for the same issue |
| `environment` | string \| null | Environment filter |
| `owner` | string \| null | Owner (user:ID or team:ID) |
| `projects` | array | Project slugs |
| `dateCreated` | string | When the rule was created |
| `detectorIds` | array | Detectors the workflow is attached to |
| `org` | string | Organization slug |
| `project` | string | Project slug |

**Examples:**

```bash
# View an issue alert rule by ID (organization and project auto-detected)
sentry alert issues view 12345

# View by ID in an explicit project
sentry alert issues view my-org/my-project/12345

# View by name
sentry alert issues view my-org/my-project/'Error Spike'
```

### `sentry alert issues create [<target>]`

Create an issue alert rule

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | &lt;org&gt;/&lt;project&gt;, auto-detected project, or &lt;project&gt; (search) |

**Flags:**
- `--name <value> - Rule name`
- `-c, --condition <value>... - Trigger condition JSON or name such as first-seen (repeatable, or pass one JSON array)`
- `-a, --action <value>... - Action object JSON (repeatable, or pass one JSON array)`
- `--frequency <value> - Frequency in minutes - (default: 30)`
- `--environment <value> - Environment filter`
- `--filter <value>... - Filter object JSON (repeatable, or pass one JSON array)`
- `-m, --filter-match <value> - Filter match mode: all or any`
- `--owner <value> - Owner (team:user style value accepted by Sentry API)`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `id` | string | Alert rule ID |
| `name` | string | Alert rule name |
| `status` | string | Rule status (active, disabled) |
| `dryRun` | boolean | True when --dry-run made no change |
| `body` | object | Request body that would be sent (--dry-run) |
| `project` | string | Project slug |

**Examples:**

```bash
# Alert on new issues and email a team
sentry alert issues create my-org/my-project --name 'New Issues' --condition '{"type":"first_seen_event","comparison":true,"conditionResult":true}' --action '{"type":"email","data":{},"config":{"targetType":"team","targetIdentifier":"1"}}'

# Preview a high-priority alert that emails a user at most every 30 minutes
sentry alert issues create my-org/my-project --name 'High Priority' --condition '{"type":"new_high_priority_issue","comparison":true,"conditionResult":true}' --action '{"type":"email","data":{},"config":{"targetType":"user","targetIdentifier":"56789"}}' --frequency 30 --dry-run

# Alert on new issues and regressions, using trigger names
sentry alert issues create my-org/my-project --name 'New or Regressed' --condition first-seen,regression --action '{"type":"email","data":{},"config":{"targetType":"team","targetIdentifier":"1"}}'

# Alert when an issue sees more than 50 events in a day (filters only, checked on every event)
sentry alert issues create my-org/my-project --name 'Busy Issues' --filter '{"type":"event_frequency_count","comparison":{"value":50,"interval":"1d"},"conditionResult":true}' --action '{"type":"email","data":{},"config":{"targetType":"team","targetIdentifier":"1"}}' --frequency 1440
```

### `sentry alert issues delete <org/project/rule-id-or-name>`

Delete an issue alert rule

**Destructive:** This command deletes data or makes changes that can't easily be undone. Use `--dry-run` to preview the changes first. Confirm with the user before running it.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/project/rule-id-or-name>` | Rule id or name (same as view) |

**Flags:**
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `dryRun` | boolean | True when --dry-run made no change |
| `deleted` | boolean | True when the rule was deleted |
| `org` | string | Organization slug |
| `id` | string | Alert rule ID |
| `name` | string | Alert rule name |
| `project` | string | Project slug |

**Examples:**

```bash
# Delete an issue alert rule (prompts for confirmation)
sentry alert issues delete my-org/my-project/12345

# Delete a rule selected by name without prompting
sentry alert issues delete my-org/my-project/'My Rule' --yes

# Preview the deletion
sentry alert issues delete my-org/my-project/12345 --dry-run
```

### `sentry alert issues edit <org/project/rule-id-or-name>`

Edit an issue alert rule

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/project/rule-id-or-name>` | Rule id or name (same as view) |

**Flags:**
- `--name <value> - New rule name`
- `--status <value> - Rule status: active or disabled`
- `-c, --condition <value>... - Trigger condition JSON or name such as first-seen (repeatable, or pass one JSON array)`
- `-a, --action <value>... - Action object JSON (repeatable, or pass one JSON array)`
- `--frequency <value> - Frequency in minutes`
- `--environment <value> - Environment value (pass empty string to clear)`
- `--filter <value>... - Filter object JSON (repeatable, or pass one JSON array)`
- `-m, --filter-match <value> - Filter match mode: all or any`
- `--owner <value> - Owner value (pass empty string to clear)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Alert rule ID |
| `name` | string | Alert rule name |
| `type` | string | Type of the workflow, such as alert |
| `organizationId` | string | ID of the organization the workflow belongs to |
| `createdBy` | string \| null | ID of the user who created the workflow |
| `dateCreated` | string | When the workflow was created (ISO 8601) |
| `dateUpdated` | string | When the workflow was last updated (ISO 8601) |
| `triggers` | object \| null | Conditions on which the workflow triggers |
| `actionFilters` | array \| null | Filters to run before actions fire, each with the actions to fire |
| `actionFilters[].id` | string | ID of the condition group |
| `actionFilters[].organizationId` | string | ID of the organization |
| `actionFilters[].logicType` | string | How the conditions in the group combine |
| `actionFilters[].conditions` | array | Conditions in the group |
| `actionFilters[].conditions[].id` | string | ID of the condition |
| `actionFilters[].conditions[].type` | string | Type of the condition, such as first_seen_event or level |
| `actionFilters[].conditions[].comparison` | number \| string \| boolean \| object \| array | Value the condition compares against, which depends on its type |
| `actionFilters[].conditions[].conditionResult` | boolean \| number \| unknown \| null | Result the condition produces when it matches: true for alert conditions, or the priority level for monitor conditions |
| `actionFilters[].actions` | array | Actions to fire when the conditions pass |
| `actionFilters[].actions[].id` | string | ID of the action |
| `actionFilters[].actions[].type` | string | Type of the action |
| `actionFilters[].actions[].integrationId` | string \| null | ID of the integration the action uses. Null for actions without one |
| `actionFilters[].actions[].data` | object | Extra data for the action, which depends on its type |
| `actionFilters[].actions[].config` | object | Configuration of the action, such as targetType and targetIdentifier |
| `actionFilters[].actions[].status` | string | Status of the action |
| `environment` | string \| null | Name of the environment the workflow is limited to. Null for all environments |
| `config` | object | Configuration of the workflow, such as frequency in minutes |
| `detectorIds` | array \| null | IDs of the monitors connected to the workflow |
| `enabled` | boolean | Whether the workflow is enabled |
| `lastTriggered` | string \| null | When the workflow last fired (ISO 8601) |
| `owner` | string \| null | Team or user that owns the workflow, such as user:123 or team:456 |
| `org` | string | Organization slug |
| `project` | string | Project slug |
| `status` | string | Rule status (active, disabled) |

**Examples:**

```bash
# Rename an issue alert rule
sentry alert issues edit my-org/my-project/12345 --name 'Prod errors'

# Disable a rule selected by name
sentry alert issues edit my-org/my-project/'Old name' --status disabled

# Rename and enable a rule (organization and project auto-detected)
sentry alert issues edit 12345 --name 'Renamed' --status active

# Replace the rule's conditions
sentry alert issues edit my-org/my-project/12345 --condition '{"type":"first_seen_event","comparison":true,"conditionResult":true}'
```

### `sentry alert metrics list [<target>]`

List metric alert rules

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | &lt;org&gt;/, &lt;org&gt;/&lt;project&gt; (project ignored), or &lt;project&gt; (search) |

**Flags:**
- `-w, --web - Open in browser`
- `-n, --limit <value> - Maximum number of metric alert rules to list - (default: "25")`
- `-q, --query <value> - Filter rules by name`
- `-c, --cursor <value> - Pagination cursor (use "next" for next page, "prev" for previous)`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `config` | object | Configuration of the monitor, which depends on its type |
| `conditionGroup` | object \| null | Conditions that decide the monitor's status |
| `workflowIds` | array \| null | IDs of the alerts connected to the monitor |
| `id` | string | Alert rule ID |
| `name` | string | Alert rule name |
| `status` | number \| string | 0 or absent when active, 1 when disabled |
| `query` | string | Event filter |
| `aggregate` | string | Aggregate the threshold watches |
| `dataset` | string | Dataset the query runs on |
| `timeWindow` | number | Time window in minutes |
| `environment` | string \| null | Environment filter |
| `owner` | string \| null | Owner (user:ID or team:ID) |
| `projects` | array | Project slugs |
| `dateCreated` | string | When the rule was created |

**Examples:**

```bash
# List metric alert rules (organization auto-detected)
sentry alert metrics list

# List metric alert rules for an organization
sentry alert metrics list my-org/

# Fetch the next page
sentry alert metrics list my-org/ -c next
```

### `sentry alert metrics view <org/rule-id-or-name>`

View a metric alert rule

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/rule-id-or-name>` | Metric alert rule ID or name |

**Flags:**
- `-w, --web - Open metric alert rules page in browser`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `config` | object | Configuration of the monitor, which depends on its type |
| `conditionGroup` | object \| null | Conditions that decide the monitor's status |
| `workflowIds` | array \| null | IDs of the alerts connected to the monitor |
| `id` | string | Alert rule ID |
| `name` | string | Alert rule name |
| `status` | number \| string | 0 or absent when active, 1 when disabled |
| `query` | string | Event filter |
| `aggregate` | string | Aggregate the threshold watches |
| `dataset` | string | Dataset the query runs on |
| `timeWindow` | number | Time window in minutes |
| `environment` | string \| null | Environment filter |
| `owner` | string \| null | Owner (user:ID or team:ID) |
| `projects` | array | Project slugs |
| `dateCreated` | string | When the rule was created |
| `org` | string | Organization slug |
| `workflows` | array | Workflows the rule notifies through |
| `workflows[].id` | string | Workflow ID |
| `workflows[].name` | string | Workflow name |
| `workflows[].type` | string | Type of the workflow, such as alert |
| `workflows[].organizationId` | string | ID of the organization the workflow belongs to |
| `workflows[].createdBy` | string \| null | ID of the user who created the workflow |
| `workflows[].dateCreated` | string | When the workflow was created (ISO 8601) |
| `workflows[].dateUpdated` | string | When the workflow was last updated (ISO 8601) |
| `workflows[].triggers` | object \| null | Conditions on which the workflow triggers |
| `workflows[].actionFilters` | array \| null | Filters to run before actions fire, each with the actions to fire |
| `workflows[].actionFilters[].id` | string | ID of the condition group |
| `workflows[].actionFilters[].organizationId` | string | ID of the organization |
| `workflows[].actionFilters[].logicType` | string | How the conditions in the group combine |
| `workflows[].actionFilters[].conditions` | array | Conditions in the group |
| `workflows[].actionFilters[].conditions[].id` | string | ID of the condition |
| `workflows[].actionFilters[].conditions[].type` | string | Type of the condition, such as first_seen_event or level |
| `workflows[].actionFilters[].conditions[].comparison` | number \| string \| boolean \| object \| array | Value the condition compares against, which depends on its type |
| `workflows[].actionFilters[].conditions[].conditionResult` | boolean \| number \| unknown \| null | Result the condition produces when it matches: true for alert conditions, or the priority level for monitor conditions |
| `workflows[].actionFilters[].actions` | array | Actions to fire when the conditions pass |
| `workflows[].actionFilters[].actions[].id` | string | ID of the action |
| `workflows[].actionFilters[].actions[].type` | string | Type of the action |
| `workflows[].actionFilters[].actions[].integrationId` | string \| null | ID of the integration the action uses. Null for actions without one |
| `workflows[].actionFilters[].actions[].data` | object | Extra data for the action, which depends on its type |
| `workflows[].actionFilters[].actions[].config` | object | Configuration of the action, such as targetType and targetIdentifier |
| `workflows[].actionFilters[].actions[].status` | string | Status of the action |
| `workflows[].environment` | string \| null | Name of the environment the workflow is limited to. Null for all environments |
| `workflows[].config` | object | Configuration of the workflow, such as frequency in minutes |
| `workflows[].detectorIds` | array \| null | IDs of the monitors connected to the workflow |
| `workflows[].enabled` | boolean | Whether the workflow is enabled |
| `workflows[].lastTriggered` | string \| null | When the workflow last fired (ISO 8601) |
| `workflows[].owner` | string \| null | Team or user that owns the workflow, such as user:123 or team:456 |
| `workflowErrors` | array | Workflows that could not be fetched |
| `workflowErrors[].id` | string | Workflow ID |
| `workflowErrors[].status` | number | HTTP status of the failed fetch |

**Examples:**

```bash
# View a metric alert rule by ID (organization auto-detected)
sentry alert metrics view 12345

# View by ID in an explicit organization
sentry alert metrics view my-org/12345

# View by name
sentry alert metrics view my-org/'P95 latency alert'

# Inspect native thresholds and notification workflows
sentry alert metrics view my-org/12345 --json
```

### `sentry alert metrics create <org>/<project>[,<project>...] <name> <query> <trigger...>`

Create a metric alert rule

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org>/<project>[,<project>...] <name> <query> <trigger...>` | &lt;org&gt;/&lt;project&gt;[,&lt;project&gt;...], the rule name, the query, then trigger JSON |

**Flags:**
- `--aggregate <value> - Aggregate expression (for example count(), p95(span.duration)) - (default: "count()")`
- `--dataset <value> - Dataset: errors, events, spans, logs, metrics, sessions (error-events is errors; transaction(s) routes to spans) - (default: "spans")`
- `--time-window <value> - Evaluation window in minutes - (default: "60")`
- `--environment <value> - Environment filter`
- `--owner <value> - Owner value accepted by Sentry API`
- `--workflow <value>... - Alert (workflow) id to notify (repeatable or comma-separated)`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `id` | string | Alert rule ID |
| `name` | string | Alert rule name |
| `status` | string | Rule status (active, disabled) |
| `dryRun` | boolean | True when --dry-run made no change |
| `body` | object | Request body that would be sent (--dry-run) |

**Examples:**

```bash
# Alert when more than 100 spans match in an hour
sentry alert metrics create my-org/my-project 'Checkout errors' 'span.status:internal_error' '{"alertThreshold":100}'

# Alert when P95 span duration goes above 500ms across two projects
sentry alert metrics create my-org/web,api 'P95 latency' 'environment:prod' '{"alertThreshold":500}' --aggregate 'p95(span.duration)' --time-window 5

# Preview an alert on any matching log line that notifies through an existing alert
sentry alert metrics create my-org/my-project 'AI chat failures' 'action:ai.chat result:error' '{"alertThreshold":0,"resolveThreshold":0}' --dataset logs --time-window 5 --workflow 12345 --dry-run
```

### `sentry alert metrics delete <org/rule-id-or-name>`

Delete a metric alert rule

**Destructive:** This command deletes data or makes changes that can't easily be undone. Use `--dry-run` to preview the changes first. Confirm with the user before running it.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/rule-id-or-name>` | Rule id or name (same as view) |

**Flags:**
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `dryRun` | boolean | True when --dry-run made no change |
| `deleted` | boolean | True when the rule was deleted |
| `org` | string | Organization slug |
| `id` | string | Alert rule ID |
| `name` | string | Alert rule name |

**Examples:**

```bash
# Delete a metric alert rule (prompts for confirmation)
sentry alert metrics delete my-org/12345

# Delete a rule selected by name without prompting
sentry alert metrics delete my-org/'P95 alert' --yes
```

### `sentry alert metrics edit <org/rule-id-or-name>`

Edit a metric alert rule

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<org/rule-id-or-name>` | Rule id or name (same as view) |

**Flags:**
- `--name <value> - New rule name`
- `--status <value> - active or disabled`
- `--query <value> - Metric query filter`
- `--aggregate <value> - Aggregate expression`
- `--dataset <value> - Dataset: errors, events, spans, logs, metrics, sessions (error-events is errors; transaction(s) routes to spans)`
- `--time-window <value> - Evaluation window in minutes`
- `-t, --trigger <value>... - Trigger object JSON (repeatable, or pass one JSON array)`
- `-p, --project <value>... - Project slug filter (repeatable or comma-separated)`
- `--environment <value> - Environment value (pass empty string to clear)`
- `--owner <value> - Owner value (pass empty string to clear)`
- `--workflow <value>... - Replace connected alert (workflow) ids (repeatable or comma-separated; empty string disconnects all)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `owner` | object \| null | Team or user that owns the monitor |
| `createdBy` | string \| null | ID of the user who created the monitor |
| `latestGroup` | object \| null | Latest issue the monitor created |
| `description` | string \| null | Description of the monitor |
| `id` | string | Alert rule ID |
| `projectId` | string \| null | ID of the project the monitor belongs to |
| `name` | string | Alert rule name |
| `type` | string | Type of the monitor, such as metric_issue or error |
| `workflowIds` | array \| null | IDs of the alerts connected to the monitor |
| `dateCreated` | string | When the monitor was created (ISO 8601) |
| `dateUpdated` | string | When the monitor was last updated (ISO 8601) |
| `dataSources` | array \| null | Data sources the monitor evaluates, such as a query subscription |
| `dataSources[].id` | string | ID of the data source |
| `dataSources[].organizationId` | string | ID of the organization |
| `dataSources[].type` | string | Type of the data source |
| `dataSources[].sourceId` | string | ID of the query subscription, cron monitor or uptime subscription |
| `dataSources[].queryObj` | object \| unknown \| null | The query subscription, cron monitor or uptime subscription, which depends on type. Null when it no longer exists |
| `conditionGroup` | object \| null | Conditions that decide the monitor's status |
| `config` | object | Configuration of the monitor, which depends on its type |
| `enabled` | boolean | Whether the monitor is enabled |
| `org` | string | Organization slug |
| `status` | string | Rule status (active, disabled) |

**Examples:**

```bash
# Rename a metric alert rule
sentry alert metrics edit my-org/12345 --name 'Error budget'

# Disable a rule
sentry alert metrics edit my-org/12345 --status disabled

# Change the query and time window
sentry alert metrics edit my-org/12345 --query "environment:prod event.type:error" --time-window 15

# Switch the dataset
sentry alert metrics edit my-org/12345 --time-window 15 --dataset spans
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
