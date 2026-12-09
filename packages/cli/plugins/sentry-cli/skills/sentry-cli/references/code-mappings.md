---
name: sentry-cli-code-mappings
version: 4.8.0-dev.0
description: Manage code mappings for stack trace linking
requires:
  bins: ["sentry"]
  auth: true
---

# Code-mappings Commands

Manage code mappings for stack trace linking

### `sentry code-mappings upload <path>`

Upload code mappings for stack trace linking

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<path>` | Path to the code mappings JSON file |

**Flags:**
- `--repo <value> - Repository name (e.g., owner/repo). Auto-detected from git remote if omitted.`
- `--default-branch <value> - Default branch name. Auto-detected from git remote HEAD if omitted.`
- `--org <value> - Organization slug (overrides auto-detection)`
- `--project <value> - Project slug (overrides auto-detection)`

**Examples:**

```bash
# Upload code mappings from a JSON file
sentry code-mappings upload mappings.json

# Specify the repository explicitly
sentry code-mappings upload mappings.json --repo owner/repo

# Specify the repository and default branch
sentry code-mappings upload mappings.json --repo owner/repo --default-branch develop

# Output as JSON
sentry code-mappings upload mappings.json --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
