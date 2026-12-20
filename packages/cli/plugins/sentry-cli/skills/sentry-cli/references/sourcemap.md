---
name: sentry-cli-sourcemap
version: 4.10.0-dev.0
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

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `modified` | number | Files and WebAssembly modules changed (or that would be) |
| `skipped` | number | Files and modules left as they were |
| `files` | array | Each JavaScript file: its path, its source map's path, whether it got a debug ID, the debug ID (empty when none), and why it has none |
| `files[].jsPath` | string |  |
| `files[].mapPath` | string |  |
| `files[].injected` | boolean |  |
| `files[].debugId` | string |  |
| `files[].skipReason` | string |  |
| `wasm` | array | Each WebAssembly module with a source map: whether it got a build ID, or why it was left alone |
| `wasm[].path` | string |  |
| `wasm[].stamped` | boolean |  |
| `wasm[].skipped` | string |  |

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

### `sentry sourcemap upload [<org>/<project>] <directory>`

Upload sourcemaps to Sentry

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <directory>` | [&lt;org&gt;/&lt;project&gt;] &lt;directory containing sourcemaps, or a glob like 'dist/**'&gt; |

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

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug; absent when --allow-empty found nothing |
| `project` | string | Project slug; absent when --allow-empty found nothing |
| `release` | string | Release, when given |
| `dist` | string | Distribution, when given |
| `filesUploaded` | number | JavaScript files uploaded with their source maps |
| `wasmModulesUploaded` | number | WebAssembly modules uploaded with their source maps |

**Examples:**

```bash
# Upload sourcemaps from dist/
sentry sourcemap upload ./dist

# Upload to a given org and project
sentry sourcemap upload my-org/my-project ./dist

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

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `total` | number | JavaScript files scanned |
| `resolved` | number | Files whose source map was found: a file, inline, or remote |
| `withDebugId` | number | Files with a debug ID |
| `files` | array | Each file, relative to the directory: its source map, sourceMappingURL, whether that is inline or remote, and its debug ID |
| `files[].path` | string |  |
| `files[].mapPath` | string |  |
| `files[].sourceMappingUrl` | string |  |
| `files[].inline` | boolean |  |
| `files[].remote` | boolean |  |
| `files[].debugId` | string |  |

**Examples:**

```bash
# Report how each JS file's sourcemap resolves and whether a debug ID is injected
sentry sourcemap resolve ./dist

# Output as JSON
sentry sourcemap resolve ./dist --json

# Only scan some extensions
sentry sourcemap resolve ./build --ext .js,.mjs
```

### `sentry sourcemap react-native gradle`

Upload a React Native bundle + sourcemap (Gradle build step)

**Flags:**
- `--sourcemap <value> - Path to the sourcemap to upload`
- `--bundle <value> - Path to the bundle to upload`
- `--release <value> - Release version to publish to`
- `--dist <value>... - Distribution(s) to publish (repeatable)`
- `--wait[=<value>] - Wait for the server to fully process the uploaded files, up to the given seconds (default: 300, 0 = no limit; on in CI)`
- `--no-wait - Exit once Sentry accepts the upload, even in CI`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `bundle` | string | JavaScript bundle uploaded |
| `sourcemap` | string | Source map uploaded |
| `debugId` | string | Debug ID of the bundle; absent for Hermes without one |
| `release` | string | Release uploaded to |
| `dist` | array | Distributions uploaded to |
| `uploads` | number | Uploads made, one per distribution |

**Examples:**

```bash
# Upload a bundle and sourcemap by debug ID (called by the Gradle plugin)
sentry sourcemap react-native gradle --bundle index.android.bundle --sourcemap index.android.bundle.map

# Also associate with a release and distribution
sentry sourcemap react-native gradle --bundle index.android.bundle --sourcemap index.android.bundle.map --release com.example.app@1.0.0 --dist 1000
```

### `sentry sourcemap react-native xcode <script-arg...>`

Upload React Native sourcemaps (Xcode build step)

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<script-arg...>` | Extra arguments passed to the build script |

**Flags:**
- `-f, --force - Run even in a debug configuration`
- `--allow-fetch - Fetch sourcemaps from the packager on simulator builds`
- `--fetch-from <value> - Packager URL to fetch from (default: http://127.0.0.1:8081/)`
- `--build-script <value> - Path to the react-native-xcode.sh build script`
- `--dist <value>... - Distribution(s) to publish (repeatable)`
- `--wait[=<value>] - Wait for the server to fully process the uploaded files, up to the given seconds (default: 300, 0 = no limit; on in CI)`
- `--no-wait - Exit once Sentry accepts the upload, even in CI`
- `--no-auto-release - Don't read the release from Xcode project files`
- `--allow-xcode-infoplist-preprocessing - Run the C preprocessor over Info.plist (INFOPLIST_PREPROCESS)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `mode` | string | debug: ran the build script and uploaded nothing; fetch: fetched the source map from the packager; wrap: ran the build and uploaded its source map |
| `bundle` | string | JavaScript bundle uploaded |
| `sourcemap` | string | Source map uploaded |
| `debugId` | string | Debug ID of the bundle; absent for Hermes without one |
| `release` | string | Release uploaded to |
| `dist` | array | Distributions uploaded to |
| `uploads` | number | Uploads made, one per distribution |

**Examples:**

```bash
# Run as the Xcode build phase (usually added automatically to your build script)
sentry sourcemap react-native xcode
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
