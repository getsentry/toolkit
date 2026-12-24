---
name: sentry-cli-code-mapping
version: 4.10.0-dev.0
description: Manage code mappings for stack trace linking
requires:
  bins: ["sentry"]
  auth: true
---

# Code-mapping Commands

Manage code mappings for stack trace linking

### `sentry code-mapping upload [<org>/<project>] <path>`

Upload code mappings for stack trace linking

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <path>` | [&lt;org&gt;/&lt;project&gt;] &lt;code mappings JSON file&gt; |

**Flags:**
- `--repo <value> - Repository name (e.g., owner/repo). Auto-detected from git remote if omitted.`
- `--default-branch <value> - Default branch name. Auto-detected from git remote HEAD if omitted.`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `project` | string | Project slug |
| `repository` | string | Repository the mappings point to |
| `defaultBranch` | string | Default branch of the mappings |
| `created` | number | Mappings created |
| `updated` | number | Mappings updated |
| `errors` | number | Mappings that failed |
| `totalMappings` | number | Mappings in the file |
| `errorDetails` | array | Each failed mapping: its stackRoot and sourceRoot, and why |
| `errorDetails[].stackRoot` | string |  |
| `errorDetails[].sourceRoot` | string |  |
| `errorDetails[].detail` | string |  |

**Examples:**

```bash
# Upload code mappings from a JSON file
sentry code-mapping upload mappings.json

# Specify the repository explicitly
sentry code-mapping upload mappings.json --repo owner/repo

# Specify the repository and default branch
sentry code-mapping upload mappings.json --repo owner/repo --default-branch develop

# Output as JSON
sentry code-mapping upload mappings.json --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
