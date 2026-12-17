---
name: sentry-cli-docs
version: 4.9.0-dev.0
description: Search and query current Sentry documentation
requires:
  bins: ["sentry"]
  auth: true
---

# Docs Commands

Search and query current Sentry documentation

### `sentry docs list <keywords...>`

Find Sentry documentation pages by keyword or pattern

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<keywords...>` | Documentation keywords |

**Flags:**
- `-e, --regexp <value>... - Only pages whose title or URL path matches this regular expression (repeatable)`
- `-n, --limit <value> - Maximum pages to return (1-50) - (default: "8")`
- `-f, --fresh - Refresh the cached docs index before searching`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `results` | array | Matching pages, best match first |
| `warnings` | array | What the search changed about the input, such as a corrected typo |

**Examples:**

```bash
# Find pages by keywords
sentry docs list nextjs tracing

# Combine several topics
sentry docs list tracing cloudflare tanstack start

# Match URL paths with a regular expression
sentry docs list -e 'guides/(nextjs|remix|sveltekit)/manual-setup$'

# Combine a pattern and words
sentry docs list -e '/python/integrations/' celery

# Output as JSON
sentry docs list source maps vite --json
```

### `sentry docs query <question...>`

Ask a cited question about Sentry documentation

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<question...>` | Natural-language docs question |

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
