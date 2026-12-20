---
name: sentry-cli-info
version: 4.10.0-dev.0
description: Print configuration and verify authentication
requires:
  bins: ["sentry"]
  auth: true
---

# Info Commands

Print configuration and verify authentication

### `sentry info`

Print configuration and verify authentication

**Flags:**
- `--config-status-json - Emit configuration + auth status as JSON (for external tooling); always exits 0`
- `--no-defaults - Verify only authentication, without requiring a default org/project`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `config` | object | Default org and project (null when unset) and the Sentry URL |
| `auth` | object | Auth method (null when not logged in), and whether the server accepted it |
| `have_dsn` | boolean | Whether SENTRY_DSN is set |
| `user` | object | The authenticated user, when the server accepted the credentials |

**Examples:**

```bash
# Print the resolved config and verify authentication
sentry info

# Verify only authentication (don't require a default org/project)
sentry info --no-defaults

# Machine-readable status for external tooling (always exits 0)
sentry info --config-status-json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
