---
name: sentry-cli-cli
version: 4.10.0-dev.0
description: CLI-related commands
requires:
  bins: ["sentry"]
  auth: true
---

# CLI Commands

CLI-related commands

### `sentry cli completion [<shell>]`

Print the shell completion script

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<shell>]` | Shell to generate completions for (bash, zsh, or fish) |

**Examples:**

```bash
# Print completions for your current shell (auto-detected from $SHELL)
sentry cli completion

# Install zsh completions
sentry cli completion zsh > ~/.local/share/zsh/site-functions/_sentry

# Load bash completions into the current shell
eval "$(sentry cli completion bash)"

# Install fish completions
sentry cli completion fish > ~/.config/fish/completions/sentry.fish
```

### `sentry cli defaults <key value...>`

View and manage default settings

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<key value...>` | Setting key and optional value |

**Flags:**
- `--clear - Clear the specified default, or all defaults if no key is given`
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `action` | string | What the command did: show, set, clear or clear-all |
| `defaults` | object | Every default after the command, null when unset |
| `changed` | object | The default set or cleared, with its old and new value |

**Examples:**

```bash
# Show all current defaults
sentry cli defaults

# Same as above (aliases: ls, show)
sentry cli defaults list

# Set the default organization
sentry cli defaults org my-org

# Set the default project
sentry cli defaults project my-project

# Set the default Sentry URL (self-hosted)
sentry cli defaults url https://sentry.example.com

# Set custom HTTP headers (self-hosted, e.g. for IAP/proxies)
sentry cli defaults headers "X-IAP: token"

# Set a custom CA certificate (self-hosted, behind a TLS proxy)
sentry cli defaults ca-cert /path/to/ca.pem

# Disable telemetry
sentry cli defaults telemetry off

# Stop installing agent skills on upgrade
sentry cli defaults agent-skills off

# Disable inline terminal images
sentry cli defaults graphics off

# Hide Tip: hints in command output
sentry cli defaults tips off

# Stop linking projects to repositories automatically
sentry cli defaults auto-link off

# Clear a single default
sentry cli defaults org --clear

# Clear all defaults without prompting
sentry cli defaults --clear --yes
```

### `sentry cli feedback <message...>`

Send feedback about the CLI

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<message...>` | Your feedback message |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `sent` | boolean | Whether the feedback was sent |
| `message` | string | The feedback sent |

**Examples:**

```bash
# Send positive feedback
sentry cli feedback i love this tool

# Report an issue
sentry cli feedback the issue view is confusing
```

### `sentry cli fix`

Diagnose and repair CLI database issues

**Flags:**
- `--dry-run - Show what would be fixed without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `dbPath` | string | Path of the CLI's database |
| `schemaVersion` | number | Database schema version expected |
| `dryRun` | boolean | Whether repairs were skipped |
| `issues` | array | Every problem found, with its repair |
| `issues[].category` | string | Kind of problem: ownership, permission or schema |
| `issues[].description` | string | The problem |
| `issues[].repaired` | boolean | Whether the repair worked; absent when not attempted |
| `issues[].repairMessage` | string | What the repair did, or why it failed |
| `repairFailed` | boolean | Whether at least one repair failed |
| `instructions` | string | What to do by hand when a repair isn't possible |

**Examples:**

```bash
# Fix database issues
sentry cli fix

# Fix root-owned files
sudo sentry cli fix

# Show what would be fixed without making changes
sentry cli fix --dry-run
```

### `sentry cli import`

Import settings from legacy .sentryclirc files

**Flags:**
- `-y, --yes - Skip confirmation prompt`
- `-n, --dry-run - Show what would happen without making changes`
- `--url <value> - Explicitly trust this URL (bypasses same-file trust check)`
- `--skip-validation - Skip token validation against the Sentry API`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `imported` | boolean | Whether the import ran |
| `stored` | object | Which settings were stored: token, url, org and project |
| `tokenValid` | boolean | Whether the token worked against the API; absent if not checked |
| `user` | object | The token's user, when it was checked |
| `warnings` | array | Warnings from the import |

**Examples:**

```bash
# Scan for .sentryclirc files and import interactively
sentry cli import

# Preview what would be imported
sentry cli import --dry-run

# Skip the confirmation prompt (CI-safe)
sentry cli import --yes

# Explicitly trust a self-hosted URL
sentry cli import --url https://sentry.example.com

# Skip API validation of the imported token
sentry cli import --skip-validation
```

### `sentry cli setup`

Configure shell integration

**Flags:**
- `--install - Install the binary from a temp location to the system path`
- `--method <value> - Installation method (curl, brew, npm, pnpm, bun, yarn)`
- `--channel <value> - Release channel to persist (stable or nightly)`
- `--no-modify-path - Skip PATH modification`
- `--no-completions - Skip shell completion installation`
- `--no-agent-skills - Skip agent skill installation for AI coding assistants`
- `--quiet - Suppress output (for scripted usage)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `messages` | array | What setup did, step by step |
| `warnings` | array | Best-effort steps that failed without stopping setup |
| `freshInstall` | boolean | Whether a new binary was installed |
| `binaryPath` | string | Path of the installed binary |
| `version` | string | CLI version |

**Examples:**

```bash
# Run full setup (PATH, completions, agent skills)
sentry cli setup

# Record the install method
sentry cli setup --method curl

# Place the binary and configure the shell
sentry cli setup --install

# Skip PATH modification
sentry cli setup --no-modify-path

# Skip shell completions
sentry cli setup --no-completions

# Skip agent skill installation
sentry cli setup --no-agent-skills
```

### `sentry cli uninstall`

Uninstall Sentry CLI

**Destructive:** This command deletes data or makes changes that can't easily be undone. Use `--dry-run` to preview the changes first. Confirm with the user before running it.

**Flags:**
- `--keep-config - Keep the config directory (default ~/.config/sentry) and auth tokens`
- `-y, --yes - Skip confirmation prompt`
- `-f, --force - Force the operation without confirmation`
- `-n, --dry-run - Show what would happen without making changes`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `removed` | array | What was removed |
| `skipped` | array | What wasn't there to remove |
| `failed` | array | What couldn't be removed, with the error |
| `failed[].label` | string |  |
| `failed[].error` | string |  |
| `dryRun` | boolean | Whether nothing was removed |

**Examples:**

```bash
# Show what would be removed
sentry cli uninstall --dry-run

# Uninstall, keeping the config directory
sentry cli uninstall --yes --keep-config

# Full uninstall with confirmation
sentry cli uninstall
```

### `sentry cli upgrade [<version>]`

Update the Sentry CLI to the latest version

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<version>]` | Specific version (e.g. 0.5.0), "nightly"/"stable" to switch channel, or "undo" to return to the previous version; omit to update within current channel |

**Flags:**
- `--check - Check for updates without installing`
- `--force - Force upgrade even if already on the latest version`
- `--offline - Upgrade using only cached version info and patches (no network)`
- `--no-agent-skills - Skip agent skill installation for AI coding assistants`
- `--method <value> - Installation method to use (curl, brew, npm, pnpm, bun, yarn)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `action` | string | What happened: upgraded, downgraded, up-to-date or checked |
| `currentVersion` | string | Version before the upgrade |
| `targetVersion` | string | Version installed, or the latest one available |
| `channel` | string | Release channel: stable or nightly |
| `method` | string | How the CLI is installed |
| `forced` | boolean | Whether --force was passed |
| `offline` | boolean | Whether the upgrade used the cached release, offline |
| `warnings` | array | Warnings |
| `restoredDatabase` | string | `cli upgrade undo`: the version whose database was restored |
| `changelog` | object | Changes between the two versions; absent offline or when the fetch failed |

**Examples:**

```bash
# Update to the latest version on the persisted channel
sentry cli upgrade

# Check for updates without installing
sentry cli upgrade --check

# Switch to the nightly channel and update
sentry cli upgrade nightly

# Switch back to the stable channel and update
sentry cli upgrade stable

# Install a specific stable version
sentry cli upgrade 0.5.0

# Return to the version before the last upgrade
sentry cli upgrade undo

# Force re-download even if up to date
sentry cli upgrade --force

# Force using npm to upgrade
sentry cli upgrade --method npm

# Upgrade from cached patches (no network)
sentry cli upgrade --offline

# Skip reinstalling agent skills
sentry cli upgrade --no-agent-skills
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
