---
name: sentry-cli-docs
version: 4.10.0-dev.0
description: Search and query current Sentry documentation
requires:
  bins: ["sentry"]
  auth: true
---

# Docs Commands

Search and query current Sentry documentation

### `sentry docs list <keywords...>`

Find Sentry documentation pages by keyword

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<keywords...>` | Documentation keywords |

**Flags:**
- `-e, --regexp <value>... - Only pages whose title or URL path matches this regular expression (repeatable)`
- `-n, --limit <value> - Maximum matches to return (1-20) - (default: "8")`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `results` | array | Matching pages: title, URL and description |
| `results[].title` | string |  |
| `results[].url` | string |  |
| `results[].description` | string |  |

**Examples:**

```bash
# Search the documentation index
sentry docs list "source maps"

# Limit the number of results
sentry docs list "session replay privacy" --limit 5

# Match URL paths with a regular expression
sentry docs list -e '/python/integrations/(django|flask)$'

# Output as JSON
sentry docs list "source maps" --json
```

### `sentry docs query <question...>`

Ask a cited question about Sentry documentation

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<question...>` | Natural-language docs question |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `answer` | string | The answer |
| `sources` | array | URLs of the pages it used |
| `detectedContext` | object | Project context found in the current directory and sent with the question: frameworks, languages, and whether Sentry is set up |

**Examples:**

```bash
# Ask a documentation question
sentry docs "How do I configure tracing in Next.js?"

# Use the explicit subcommand
sentry docs query "How do I upload source maps?"

# Use the search alias
sentry docs search "How does session replay mask text?"

# Output the answer as JSON
sentry docs "How do I configure tracing?" --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
