---
name: sentry-cli-sourcemap
version: 0.52.0-dev.0
description: Manage sourcemaps
requires:
  bins: ["sentry"]
  auth: true
---

# Sourcemap Commands

Manage sourcemaps

### `sentry sourcemap inject <directory>`

Inject debug IDs into JavaScript files and sourcemaps

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<directory>` | Directory to scan for JS + sourcemap pairs |

**Flags:**
- `--ext <value>... - File extensions to process, repeatable or comma-separated (default: .js,.cjs,.mjs)`
- `--ignore <value>... - Glob patterns to exclude (gitignore-style), repeatable or comma-separated`
- `--ignore-file <value>... - Path to a file with gitignore-style patterns to exclude (repeatable)`
- `--dry-run - Show what would be modified without writing`
- `--allow-empty - Exit successfully when no JS + sourcemap pairs are found (default: error out to catch silent build misconfigurations)`

**Examples:**

```bash
# Inject debug IDs into all JS files in dist/
sentry sourcemap inject ./dist

# Preview changes without writing
sentry sourcemap inject ./dist --dry-run

# Only process specific extensions
sentry sourcemap inject ./build --ext .js,.mjs

# Allow a directory with no sourcemaps
sentry sourcemap inject ./maybe-empty --allow-empty
```

### `sentry sourcemap upload <directory>`

Upload sourcemaps to Sentry

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<directory>` | Directory containing sourcemaps, or a glob like 'dist/**' |

**Flags:**
- `--release <value> - Release version to associate with the upload`
- `--dist <value> - Distribution identifier to disambiguate builds within a release`
- `--url-prefix <value> - URL prefix for uploaded files - (default: "~/")`
- `--ext <value>... - File extensions to process, repeatable or comma-separated (default: .js,.cjs,.mjs)`
- `--ignore <value>... - Glob patterns to exclude (gitignore-style), repeatable or comma-separated`
- `--ignore-file <value>... - Path to a file with gitignore-style patterns to exclude (repeatable)`
- `--strip-prefix <value>... - Strip a prefix from uploaded file paths and from the sources paths inside sourcemaps (e.g. 'build/'; repeatable, first match wins)`
- `--strip-common-prefix - Automatically strip the longest common path prefix from all files, and each sourcemap's common sources directory`
- `--no-rewrite - Upload files as-is without injecting debug IDs`
- `--allow-empty - Exit successfully when no JS + sourcemap pairs are found or the directory does not exist (default: error out to catch silent build misconfigurations)`
- `--wait[=<value>] - Wait for the server to fully process the uploaded files, up to the given seconds (default: 300, 0 = no limit; on in CI)`
- `--no-wait - Exit once Sentry accepts the upload, even in CI`

**Examples:**

```bash
# Upload sourcemaps from dist/
sentry sourcemap upload ./dist

# Upload only the files a glob matches
sentry sourcemap upload '.next/static/**'

# Associate with a release
sentry sourcemap upload ./dist --release 1.0.0

# Set a custom URL prefix
sentry sourcemap upload ./dist --url-prefix '~/static/js/'

# Don't fail when no sourcemaps are found
sentry sourcemap upload ./dist --allow-empty

# Set a release and distribution
sentry sourcemap upload ./dist --release 1.0.0 --dist 12345

# Upload without rewriting sourcemaps
sentry sourcemap upload ./dist --no-rewrite

# Only upload some extensions
sentry sourcemap upload ./dist --ext .js,.mjs

# Wait for Sentry to process the upload outside CI
sentry sourcemap upload ./dist --wait

# Wait up to ten minutes for processing
sentry sourcemap upload ./dist --wait=600
```

### `sentry sourcemap resolve <directory>`

Resolve and report sourcemap linkage for JavaScript files

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<directory>` | Directory to scan for JS files |

**Flags:**
- `--ext <value>... - File extensions to process, repeatable or comma-separated (default: .js,.cjs,.mjs)`
- `--ignore <value>... - Glob patterns to exclude (gitignore-style), repeatable or comma-separated`
- `--ignore-file <value>... - Path to a file with gitignore-style patterns to exclude (repeatable)`

**Examples:**

```bash
# Report how each JS file's sourcemap resolves and whether a debug ID is injected
sentry sourcemap resolve ./dist

# Output as JSON
sentry sourcemap resolve ./dist --json

# Only scan some extensions
sentry sourcemap resolve ./build --ext .js,.mjs
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
