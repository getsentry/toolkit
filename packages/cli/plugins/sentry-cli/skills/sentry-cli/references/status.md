---
name: sentry-cli-status
version: 4.10.0-dev.0
description: Check Sentry service status
requires:
  bins: ["sentry"]
  auth: true
---

# Status Commands

Check Sentry service status

### `sentry status view`

View Sentry service status

**Flags:**
- `--url <value> - Status page base URL to query - (default: "https://status.sentry.io")`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `indicator` | string | Overall status: none, minor, major, critical or maintenance |
| `description` | string | Overall status, in words |
| `url` | string | Status page URL |
| `components` | array | Each service and its status |
| `incidents` | array | Unresolved incidents: name, status, impact and link |

**Examples:**

```bash
# Show the current status of Sentry's services
sentry status

# Get machine-readable status (useful in scripts)
sentry status --json

# Check a self-hosted or regional status page (Statuspage CNAME)
sentry status --url https://status.acme.com
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
