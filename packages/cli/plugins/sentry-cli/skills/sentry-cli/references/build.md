---
name: sentry-cli-build
version: 4.10.0-dev.0
description: Manage mobile build artifacts
requires:
  bins: ["sentry"]
  auth: true
---

# Build Commands

Manage mobile build artifacts

### `sentry build upload [<org>/<project>] <path...>`

Upload builds to a project

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <path...>` | [&lt;org&gt;/&lt;project&gt;] &lt;build&gt;... (APK, AAB, IPA, or XCArchive) |

**Flags:**
- `--build-configuration <value> - Build configuration for the upload (defaults to the current version)`
- `--release-notes <value> - Release notes for the build`
- `--install-group <value>... - Install group(s) for this build (repeatable); builds sharing a group show updates for each other`
- `--dsym <value>... - dSYM bundle, directory of bundles, or ZIP for a single IPA (repeatable)`
- `--head-sha <value> - VCS commit SHA (defaults to the current commit)`
- `--base-sha <value> - VCS base commit SHA (defaults to the merge-base with the base ref)`
- `--vcs-provider <value> - VCS provider (defaults to the current remote's provider)`
- `--head-repo-name <value> - Head repository name, e.g. owner/repo (defaults to the current)`
- `--base-repo-name <value> - Base repository name, e.g. owner/repo (for forks)`
- `--head-ref <value> - Head branch/reference (defaults to the current branch)`
- `--base-ref <value> - Base branch/reference (defaults to the merge-base tracking ref)`
- `--pr-number <value> - Pull request number (auto-detected in pull_request GitHub Actions runs)`
- `--force-git-metadata - Force collecting git metadata even outside CI (conflicts with --no-git-metadata)`
- `--no-git-metadata - Disable automatic git metadata collection`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `builds` | array | Each build file: its path, and the artifact URL, or null and the error when it failed |
| `builds[].path` | string |  |
| `builds[].artifactUrl` | string \| null |  |
| `builds[].error` | string \| null |  |
| `uploadedCount` | number | Builds uploaded |

**Examples:**

```bash
# Upload an Android build
sentry build upload ./app-release.apk

# Upload an XCArchive directory
sentry build upload ./MyApp.xcarchive

# Upload an IPA with a build configuration
sentry build upload ./MyApp.ipa --build-configuration Release

# Attach debug symbols to an IPA
sentry build upload ./MyApp.ipa --dsym ./MyApp.app.dSYM --dsym ./frameworks-dsyms.zip

# Upload with release notes
sentry build upload ./app.aab --build-configuration Release --release-notes "Nightly"

# Tag a build with install groups
sentry build upload ./app.aab --install-group qa --install-group beta

# Attach explicit git metadata
sentry build upload ./app.aab --head-sha "$GIT_SHA" --pr-number 42 --base-ref main
```

### `sentry build download <build-id>`

Download a build artifact

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<build-id>` | ID of the build to download |

**Flags:**
- `-o, --output <value> - Output path, or - for stdout (default: the artifact's name in the current directory)`
- `-f, --force - Replace the output file if it already exists`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `buildId` | string | ID of the build downloaded |
| `org` | string | Organization slug |
| `output` | string | Path the artifact was written to |
| `format` | string | Artifact format: ipa or apk |

**Examples:**

```bash
# Download a build artifact by ID
sentry build download 1234567890

# Download to a specific path
sentry build download 1234567890 --output ./app.ipa

# Write the artifact to stdout
sentry build download 1234567890 --output - > app.ipa

# Output the result as JSON
sentry build download 1234567890 --json
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
