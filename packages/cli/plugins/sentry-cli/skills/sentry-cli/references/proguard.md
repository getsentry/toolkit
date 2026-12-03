---
name: sentry-cli-proguard
version: 0.52.0-dev.0
description: Work with ProGuard/R8 mapping files
requires:
  bins: ["sentry"]
  auth: true
---

# Proguard Commands

Work with ProGuard/R8 mapping files

### `sentry proguard upload <path...>`

Upload ProGuard/R8 mapping files to Sentry

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<path...>` | Paths to ProGuard/R8 mapping files |

**Flags:**
- `-u, --uuid <value> - Force a specific UUID instead of computing from file content (only valid with a single file)`
- `--no-upload - Compute and print UUIDs without uploading (dry-run)`
- `--require-one - Require at least one mapping file (error if none provided)`
- `--write-properties <value> - Write the mapping UUIDs to this Java properties file as io.sentry.ProguardUuids`

**Examples:**

```bash
# Upload a ProGuard/R8 mapping file
sentry proguard upload ./app/build/outputs/mapping/release/mapping.txt

# Upload multiple mapping files
sentry proguard upload mapping-release.txt mapping-debug.txt

# Validate without uploading
sentry proguard upload mapping.txt --no-upload

# Fail if no mapping files are found (useful in CI)
sentry proguard upload ./mapping/ --require-one

# Upload with an explicit UUID
sentry proguard upload mapping.txt --uuid 5db7294d-87fc-5726-a5c0-4a90679657a5
```

### `sentry proguard uuid <path>`

Compute the UUID for a ProGuard mapping file

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<path>` | Path to the ProGuard mapping file |

**Examples:**

```bash
# Compute the UUID for a ProGuard/R8 mapping file
sentry proguard uuid ./app/build/outputs/mapping/release/mapping.txt

# Output as JSON (includes the file path)
sentry proguard uuid mapping.txt --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
