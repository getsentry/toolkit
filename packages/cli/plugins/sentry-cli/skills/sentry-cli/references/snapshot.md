---
name: sentry-cli-snapshot
version: 4.10.0-dev.0
description: Manage and compare snapshots
requires:
  bins: ["sentry"]
  auth: true
---

# Snapshot Commands

Manage and compare snapshots

### `sentry snapshot diff <base-dir> <head-dir>`

Compare two directories of snapshot images

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<base-dir>` | Path to the baseline image directory |
| `<head-dir>` | Path to the head image directory |

**Flags:**
- `-o, --output <value> - Directory for diff mask images (default: ./diff-output/)`
- `--threshold <value> - Pixel color difference threshold (0.0-1.0) - (default: "0.01")`
- `--no-antialiasing - Disable antialiasing detection`
- `--fail-on-diff - Exit non-zero if any diffs (changed/added/removed/errored) are found`
- `--selective - Treat images missing from head as skipped instead of removed`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `baseDir` | string | Directory of the baseline images |
| `headDir` | string | Directory of the head images |
| `outputDir` | string | Directory the diff masks go to |
| `threshold` | number | Pixel color difference threshold, 0.0 to 1.0 |
| `summary` | object | Image counts: total and by status |
| `images` | array | Each image: its name and status, and for a changed one the share and count of pixels that differ and its diff mask |
| `images[].name` | string |  |
| `images[].status` | string |  |
| `images[].diffPercentage` | number |  |
| `images[].diffPixelCount` | number |  |
| `images[].diffMaskPath` | string |  |
| `images[].error` | string |  |

**Examples:**

```bash
# Compare two directories of snapshot images locally
sentry snapshot diff ./baseline ./head

# Exit non-zero if any images changed, with a custom threshold
sentry snapshot diff ./baseline ./head --fail-on-diff --threshold 0.02

# Write diff masks to a directory
sentry snapshot diff ./baseline ./head --output ./diffs/
```

### `sentry snapshot download [<snapshot-id|app-id>]`

Download baseline snapshot images

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<snapshot-id|app-id>]` | Snapshot ID, or an app ID (e.g. my-app) to take its latest baseline |

**Flags:**
- `--branch <value> - Git branch to take the app's latest baseline from (cannot be used with a snapshot ID)`
- `-o, --output <value> - Directory for extracted images (default: ./snapshots-base/)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `org` | string | Organization slug |
| `snapshotId` | string | ID of the snapshot downloaded |
| `output` | string | Directory the images went to |
| `imageCount` | number | Images extracted |

**Examples:**

```bash
# Download a specific baseline snapshot by ID
sentry snapshot download 1234567890

# Download the latest baseline for an app, filtered by branch
sentry snapshot download my-app --branch main

# Extract images to a specific directory
sentry snapshot download my-app --output ./baseline/
```

### `sentry snapshot list [<org/project>]`

List snapshots

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org/project>]` | &lt;org&gt;/ (all projects), &lt;org&gt;/&lt;project&gt;, or &lt;project&gt; (search) |

**Flags:**
- `--app-id <value> - Only snapshots of this app ID (e.g. com.example.app)`
- `--branch <value> - Only snapshots from this Git branch`
- `-n, --limit <value> - Number of snapshots (1-100) - (default: "25")`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`
- `-c, --cursor <value> - Navigate pages: "next", "prev", "first" (or raw cursor string)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `head_artifact_id` | string | ID of the build the snapshot belongs to, which identifies the snapshot |
| `project_id` | string | ID of the project |
| `project_slug` | string | Slug of the project |
| `app_id` | string \| null | App identifier of the build |
| `state` | string | State of the build: UPLOADING, UPLOADED, PROCESSED or FAILED |
| `image_count` | number | Number of images in the snapshot |
| `is_selective` | boolean | Whether the upload contained only a subset of the app's images |
| `date_added` | string | When the build was uploaded (ISO 8601) |
| `vcs_info` | object | Version control details of the build. Empty when the build has none |

**Examples:**

```bash
# List snapshots (organization auto-detected)
sentry snapshot list

# List snapshots across every project in an organization
sentry snapshot list my-org/

# List one app's snapshots on a branch
sentry snapshot list my-org/mobile --app-id com.example.app --branch main

# Fetch the next page
sentry snapshot list my-org/ -c next

# Output as JSON
sentry snapshot list --json
```

### `sentry snapshot upload [<org>/<project>] <path>`

Upload snapshots to a project

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <path>` | [&lt;org&gt;/&lt;project&gt;] &lt;folder containing images to upload&gt; |

**Flags:**
- `--app-id <value> - The application identifier`
- `--diff-threshold <value> - Only report an image as changed when its difference exceeds this fraction (0.0–1.0, e.g. 0.01 = 1%)`
- `--selective - This upload contains only a subset of images (removals/renames won't be detected on PRs)`
- `--all-image-file-names <value> - Comma-separated list of all image names in the full suite (for selective uploads; implies --selective)`
- `--all-image-file-names-file <value> - Path to a file listing all image names, one per line (for selective uploads; implies --selective)`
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

| Field | Type | Description |
|-------|------|-------------|
| `imagesFound` | number | Image files found |
| `uploaded` | number | Images uploaded |
| `skipped` | number | Images already uploaded before |
| `snapshot` | object \| null | The snapshot created, with its artifactId, imageCount and snapshotUrl; null when there was nothing to record |

**Examples:**

```bash
# Upload a folder of screenshots as a snapshot for an app
sentry snapshot upload ./screenshots --app-id com.example.app

# Upload only a subset of images (removals/renames not inferred on PRs)
sentry snapshot upload ./screenshots --app-id my-app --selective

# Only flag images that differ by more than 1%
sentry snapshot upload ./screenshots --app-id my-app --diff-threshold 0.01
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
