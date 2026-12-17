---
name: sentry-cli-attribute
version: 4.9.0-dev.0
description: Explore span, log, and metric attributes
requires:
  bins: ["sentry"]
  auth: true
---

# Attribute Commands

Explore span, log, and metric attributes

### `sentry attribute list [<target>] [<filter>]`

List attribute keys for spans, logs, or metrics

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<target>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |
| `[<filter>]` | Text in attribute names and/or has:&lt;key&gt; terms, e.g. 'gen_ai has:http.method' |

**Flags:**
- `-d, --dataset <value> - Dataset to list attributes for (spans, logs, metrics) - (default: "spans")`
- `--type <value>... - Only show attributes of these types: string, number, boolean, array. Repeat the flag for each type or pass a comma-separated list (e.g. --type string,number)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "7d")`
- `-n, --limit <value> - Maximum number of attributes to list - (default: "25")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | Attribute display name |
| `key` | string | Exact key for --query and --fields |
| `type` | string | string, number, boolean, or array |
| `source` | string | sentry (built in) or user (custom) |
| `aliases` | array | Other names for the attribute |
| `context` | object | Description, examples, unit, and deprecation |

**Examples:**

```bash
# List span attribute keys for a project
sentry attribute list my-org/my-project

# List log attribute keys across the whole organization
sentry attribute list my-org/ --dataset logs

# String attributes whose names contain gen_ai (case-sensitive)
sentry attribute list my-org/ gen_ai --type string

# Discover candidates alongside an attribute
sentry attribute list my-org/ has:gen_ai.request.model

# Discover candidates alongside several keys (one quoted argument)
sentry attribute list my-org/ 'has:gen_ai.request.model has:gen_ai.usage.input_tokens'

# Text and has: filters together
sentry attribute list my-org/ 'gen_ai has:http.method'

# Discover candidates using the last 24 hours (includes built-in and virtual keys)
sentry attribute list my-org/ --period 24h

# Show more than the default 25
sentry attribute list my-org/my-project -n 100

# Show the next page of the previous listing (same flags)
sentry attribute list my-org/my-project -n 100 -c next

# Filter spans that have a discovered key
sentry span list my-org/my-project -q 'has:gen_ai.request.model'

# Find a custom numeric attribute by name
sentry attribute list my-org/my-project cart.total --type number

# Show a discovered typed key as a span column
sentry span list my-org/my-project --fields 'tags[cart.total,number]'

# Group a metric by a discovered attribute
sentry explore my-org/ --dataset metrics -m llm.token_usage -F gen_ai.request.model

# Select fields as JSON
sentry attribute list my-org/ --json --fields key,type,source
```

### `sentry attribute view <attribute...>`

View an attribute's details

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<attribute...>` | [&lt;org&gt;/&lt;project&gt;] &lt;attribute name or typed key&gt; |

**Flags:**
- `--type <value> - Attribute type: string, number, boolean, array (string when omitted)`
- `-d, --dataset <value> - Only look in one dataset (spans, logs, metrics)`
- `-t, --period <value> - Time range: "7d", "2024-01-01..2024-02-01", ">=2024-01-01" - (default: "7d")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | Attribute display name |
| `key` | string | Exact key for --query and --fields |
| `type` | string | string, number, boolean, or array |
| `source` | string | sentry (built in) or user (custom) |
| `aliases` | array | Other names for the attribute |
| `datasets` | array | Datasets the attribute was found in |
| `context` | object | Description, examples, unit, and deprecation |
| `org` | string | Organization slug |
| `project` | string | Project slug |

**Examples:**

```bash
# View a span attribute in a project
sentry attribute view my-org/my-project http.request.method

# View a custom numeric attribute by its typed key
sentry attribute view my-org/my-project 'tags[cart.total,number]'

# View a custom numeric attribute by name
sentry attribute view my-org/my-project cart.total --type number

# Select fields as JSON
sentry attribute view my-org/my-project http.request.method --json --fields name,type,source
```

### `sentry attribute context brief <attribute brief...>`

Create or change a custom attribute's brief

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<attribute brief...>` | [&lt;org&gt;/&lt;project&gt; | &lt;org&gt;/] &lt;attribute name or typed key&gt; &lt;brief&gt; |

**Flags:**
- `--type <value> - Attribute type: string, number, boolean (string when omitted)`
- `-d, --dataset <value>... - Only these datasets: spans, logs, metrics (default: every one the attribute is in)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `project` | string \| null | Project slug, or null for organization-wide context |
| `attribute` | string | Attribute name |
| `type` | string | The attribute's stored type |
| `contexts` | array | The context in each dataset after saving |

**Examples:**

```bash
# Describe an attribute in one project
sentry attribute context brief my-org/web cart.total Total cart value in USD --type number

# Describe it for the whole organization
sentry attribute context brief my-org/ cart.total Total cart value in USD --type number

# Give the attribute as a typed key
sentry attribute context brief my-org/web 'tags[cart.total,number]' Total cart value in USD
```

### `sentry attribute context details <attribute details...>`

Change a custom attribute's details

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<attribute details...>` | [&lt;org&gt;/&lt;project&gt; | &lt;org&gt;/] &lt;attribute name or typed key&gt; &lt;details&gt; |

**Flags:**
- `--type <value> - Attribute type: string, number, boolean (string when omitted)`
- `-d, --dataset <value>... - Only these datasets: spans, logs, metrics (default: every one the attribute is in)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `project` | string \| null | Project slug, or null for organization-wide context |
| `attribute` | string | Attribute name |
| `type` | string | The attribute's stored type |
| `contexts` | array | The context in each dataset after saving |

**Examples:**

```bash
# Add notes to an attribute's context in one project
sentry attribute context details my-org/web cart.total Includes tax and shipping --type number

# Add notes to the organization-wide context
sentry attribute context details my-org/ cart.total Includes tax and shipping --type number
```

### `sentry attribute context examples <attribute example...>`

Replace a custom attribute's example values

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<attribute example...>` | [&lt;org&gt;/&lt;project&gt; | &lt;org&gt;/] &lt;attribute name or typed key&gt; &lt;example&gt;... |

**Flags:**
- `--type <value> - Attribute type: string, number, boolean (string when omitted)`
- `-d, --dataset <value>... - Only these datasets: spans, logs, metrics (default: every one the attribute is in)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `project` | string \| null | Project slug, or null for organization-wide context |
| `attribute` | string | Attribute name |
| `type` | string | The attribute's stored type |
| `contexts` | array | The context in each dataset after saving |

**Examples:**

```bash
# Set an attribute's examples in one project
sentry attribute context examples my-org/web cart.total 19.99 250 --type number

# Set them by typed key, with a value that holds a space
sentry attribute context examples my-org/web 'tags[checkout.step,string]' cart 'payment details'
```

### `sentry attribute context delete <attribute...>`

Delete a custom attribute's context

**Destructive:** This command deletes data or makes changes that can't easily be undone. Use `--dry-run` to preview the changes first. Confirm with the user before running it.

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<attribute...>` | (&lt;org&gt;/&lt;project&gt; | &lt;org&gt;/) &lt;attribute name or typed key&gt; |

**Flags:**
- `--type <value> - Attribute type: string, number, boolean (string when omitted)`
- `-d, --dataset <value>... - Only these datasets: spans, logs, metrics (default: every one the attribute is in)`
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `project` | string \| null | Project slug, or null for organization-wide context |
| `attribute` | string | Attribute name |
| `type` | string | The attribute's stored type |
| `datasets` | array | Datasets the context was deleted from |
| `contexts` | array | The context in each dataset; empty when the attribute wasn't stored within retention period |
| `deleted` | boolean | Whether the context was deleted |
| `dryRun` | boolean | True when --dry-run made no change |

**Examples:**

```bash
# Delete an attribute's context in one project
sentry attribute context delete my-org/web cart.total --type number

# Delete the organization-wide context without prompting
sentry attribute context delete my-org/ cart.total --type number --yes

# Preview deleting it from logs only
sentry attribute context delete my-org/web checkout.step --dataset logs --dry-run
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
