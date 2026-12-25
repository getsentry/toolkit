

## Configuration File (`.sentryclirc`)

The CLI supports a `.sentryclirc` config file using standard INI syntax. This is the same format used by the legacy `sentry-cli` tool, so existing config files are automatically picked up.

### How It Works

The CLI looks for `.sentryclirc` files by walking up from your current directory toward the filesystem root. If multiple files are found, values from the closest file take priority, with `~/.sentryclirc` serving as a global fallback.

```ini
[defaults]
org = my-org
project = my-project

[auth]
token = sntrys_...
```

### Supported Fields

| Section | Key | Description |
|---------|-----|-------------|
| `[defaults]` | `org` | Default organization slug |
| `[defaults]` | `project` | Default project slug |
| `[defaults]` | `url` | Sentry base URL (for self-hosted) |
| `[auth]` | `token` | Auth token (mapped to `SENTRY_AUTH_TOKEN`) |

A self-hosted `url` is used only when it matches the server your credentials are scoped to, such as the server named inside an organization auth token (`sntrys_...`) in `[auth] token`, or a server you logged in to with `sentry auth login --url`. Otherwise the CLI refuses to run, so changing the `url` alone can't send your token to another host.

### Monorepo Setup

In monorepos, place a `.sentryclirc` at the repo root with your org, then add per-package configs with just the project:

```
my-monorepo/
  .sentryclirc              # [defaults] org = my-company
  packages/
    frontend/
      .sentryclirc          # [defaults] project = frontend-web
    backend/
      .sentryclirc          # [defaults] project = backend-api
```

When you run a command from `packages/frontend/`, the CLI resolves `org = my-company` from the root and `project = frontend-web` from the closest file.

### Resolution Priority

When the CLI needs to determine your org and project, it checks these sources in order:

1. **Explicit CLI arguments** — `sentry issue list my-org/my-project`
2. **Environment variables** — `SENTRY_ORG` / `SENTRY_PROJECT`
3. **`.sentryclirc` config file** — walked up from CWD, merged with `~/.sentryclirc`
4. **DSN auto-detection** — scans source code and `.env` files. On sentry.io, the CLI then links the project it found to the repository of your git remote (as a `cli` link), so the next lookup by repository and other Sentry features, such as Seer, can use it. It prints a line when it adds a link, with the `sentry project unlink` command that removes it. After you unlink a project, the CLI on that machine does not link it to the repository again. The CLI adds no link with `--dry-run`, for a DSN from the `SENTRY_DSN` environment variable, when the DSNs name several projects, or when you or the CLI already linked the project to another repository. Linking needs the `project:write` scope and is skipped quietly without it. To turn it off, run `sentry cli defaults auto-link off`
5. **Persistent defaults** — set via `sentry cli defaults`. They apply in every directory, so a DSN in the current project wins over a default saved elsewhere
6. **Linked repository** — finds the repository of your `upstream` or `origin` git remote in Sentry and uses the projects linked to it, such as by SCM-first project creation or code mappings. In a monorepo, it picks the projects whose code mappings cover the current directory. The lookup is cached for a day; `--fresh` refreshes it
7. **Directory name inference** — matches your directory name against project slugs
8. **Your account** — when you can reach exactly one organization, it is used. Commands that need a project also need that organization to have exactly one project

The first source that provides both org and project wins. For org-only commands, only the org is needed. A default organization is still checked before DSN detection.

Full issue short IDs, such as `sentry issue view FRONT-ABC`, only need the org:
`SENTRY_ORG`, `.sentryclirc`, and persistent defaults scope the lookup in that order.
Use `sentry issue view other-org/FRONT-ABC` to override the configured organization.
Project aliases retain their associated organization. See [View an issue](../commands/issue/#view-an-issue).

### Backward Compatibility

If you previously used the legacy `sentry-cli` and have a `~/.sentryclirc` file, the new CLI reads it automatically. The `[defaults]` and `[auth]` sections are fully compatible. The `[auth] token` value is mapped to the `SENTRY_AUTH_TOKEN` environment variable internally (only if the env var is not already set).

## Persistent Defaults

Use `sentry cli defaults` to set persistent defaults for organization, project, URL, custom headers, CA certificate, telemetry, agent skills, inline graphics, tips, and automatic repository links. These are stored in the CLI's local database and apply to all commands.

```bash
sentry cli defaults org my-org           # Set default organization
sentry cli defaults project my-project   # Set default project
sentry cli defaults url https://...      # Set Sentry URL (self-hosted)
sentry cli defaults telemetry off        # Disable telemetry
sentry cli defaults tips off             # Hide Tip: hints in command output
sentry cli defaults auto-link off        # Never link projects to repositories automatically
sentry cli defaults                      # Show all current defaults
sentry cli defaults org --clear          # Clear a specific default
```

See [`sentry cli defaults`](../commands/cli/#sentry-cli-defaults-key-value) for full usage.

### Disabling tips

Some commands print a `Tip: ...` hint below their output. To hide these, store the preference or set an environment variable:

```bash
sentry cli defaults tips off   # persistent
export SENTRY_DISABLE_TIPS=1   # per-session, overrides the stored preference
```

Only the tips are removed. Pagination hints, dry-run and cancellation notices, and the cache-age footer (`cached · 3m ago · use -f to refresh`) are still shown.

Hints print below the output only on a terminal. When stdout is piped or redirected, they go to stderr, so `$(sentry release propose-version)` captures just the version.

## Telemetry

The CLI sends usage data and error reports about itself to Sentry. To opt out, set `SENTRY_CLI_NO_TELEMETRY=1` or `DO_NOT_TRACK=1`, or run `sentry cli defaults telemetry off`. Either variable opts out with any value except an empty or false-like one (`0`, `false`, `no`, `off`), so `DO_NOT_TRACK=true` works too.

When telemetry can't be sent, for example while offline or when a firewall blocks Sentry, the CLI keeps it in its local database and sends up to 10 stored envelopes on each later run. The cache holds at most 100 envelopes and 4 MiB, compressed. When it's full, the oldest usage data goes first, then the oldest error reports. It discards error reports after 30 days and everything else after 4 days. Metrics, such as timings, aren't cached: when they can't be sent, they're dropped.

After the first failed send, the CLI stops sending for 5 minutes, so an unreachable Sentry delays a command's exit by about 3 seconds at most. Long-running commands, such as `sentry mcp` and `sentry local`, then try one send every 5 minutes, and send up to 10 stored envelopes once one succeeds.

Opting out deletes the cache on the next run. The library (`createSentrySDK`) never caches telemetry.

## Global Options

These flags are accepted by every command. They are not shown in individual command `--help` output, but are always available.

### `--log-level <level>`

Set the log verbosity level. Accepts: `error`, `warn`, `log`, `info`, `debug`, `trace`.

```bash
sentry issue list --log-level debug
sentry --log-level=trace cli upgrade
```

Overrides `SENTRY_LOG_LEVEL` when both are set.

### `--verbose`

Shorthand for `--log-level debug`. Enables debug-level diagnostic output.

```bash
sentry issue list --verbose
```

:::note
The `sentry api` command also uses `--verbose` to show full HTTP request/response details. When used with `sentry api`, it serves both purposes (debug logging + HTTP output).
:::

## Credential Storage

We store credentials and caches in a SQLite database (`cli.db`) inside the config directory. The location follows the [XDG Base Directory specification](https://specifications.freedesktop.org/basedir/latest/): by default the CLI uses `$XDG_CONFIG_HOME/sentry` (i.e. `~/.config/sentry/` when `XDG_CONFIG_HOME` is unset), and you can override it with `SENTRY_CONFIG_DIR`. For backward compatibility, if a legacy `~/.sentry/` directory already exists it continues to be used. The database file and its WAL side-files are created with restricted permissions (mode 600) so that only the current user can read them. The database also caches:

- Organization and project defaults
- DSN resolution results
- Region URL mappings
- Project aliases (for monorepo support)

API responses are cached separately, as compressed files under `cache/api-responses/` in the same config directory. Commands that accept `--fresh` (`-f`) skip cached responses for that run; set `SENTRY_NO_CACHE=1` to turn the cache off entirely.

See [Credential Storage](../commands/auth/#credential-storage) in the auth command docs for more details.

## Binary Install Location

When installed via the install script, the CLI binary is placed in an XDG-aligned directory. `sentry cli setup` resolves the location in this order:

1. `SENTRY_INSTALL_DIR` — explicit override
2. `$XDG_BIN_HOME` — used when set to an absolute path, per the XDG spec
3. `~/.local/bin` or `~/bin` — when either already exists and is on your `PATH`
4. `~/.local/bin` — default fallback

Older installs placed the binary in `~/.sentry/bin`. Running `sentry cli setup` moves an existing `~/.sentry/bin` binary into the resolved install directory (updating your `PATH` and recorded install metadata to match) and migrates any legacy `~/.sentry` config data (`cli.db`, `config.json`) into the XDG config directory. Both migrations are skipped when a binary or config already exists at the target.

`sentry cli upgrade` runs `setup` on the new binary, so it migrates too — but conservatively, because upgrade never edits your `PATH`. A legacy `~/.sentry/bin` binary is relocated to the XDG install directory **only when that directory is already on your `PATH`**, so the moved binary stays discoverable. If the XDG directory isn't on `PATH`, upgrade leaves the binary in place (a mislocated binary that vanished from `PATH` would break the command); run `sentry cli setup` explicitly to relocate it and update `PATH`. Legacy config data is migrated on upgrade regardless.
