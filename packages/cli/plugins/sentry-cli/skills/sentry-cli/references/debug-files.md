---
name: sentry-cli-debug-files
version: 4.9.0-dev.0
description: Work with debug information files
requires:
  bins: ["sentry"]
  auth: true
---

# Debug-files Commands

Work with debug information files

### `sentry debug-files check <path>`

Inspect a debug information file

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<path>` | Path to the debug information file |

**Examples:**

```bash
# Inspect a debug information file (auto-detects the format)
sentry debug-files check ./libexample.so

# Inspect the DWARF file inside a dSYM
sentry debug-files check MyApp.dSYM/Contents/Resources/DWARF/MyApp

# Output the report as JSON
sentry debug-files check ./app.pdb --json
```

### `sentry debug-files find <id...>`

Locate debug files for given debug identifiers

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<id...>` | Debug identifier(s) to search for |

**Flags:**
- `-t, --type <value>... - Only consider debug files of the given type (repeatable). Default: all`
- `--no-well-known - Do not look for debug files in well-known locations`
- `--no-cwd - Do not look for debug files in the current directory`
- `-p, --path <value>... - Add a directory to search recursively (repeatable)`

**Examples:**

```bash
# Locate debug files for a debug identifier on disk
sentry debug-files find <debug-id>

# Search only for dSYMs, including an extra directory
sentry debug-files find <debug-id> --type dsym --path ./build

# Search only an explicit directory and output JSON
sentry debug-files find <debug-id> --no-cwd --no-well-known -p /symbols --json
```

### `sentry debug-files upload [<org>/<project>] <path...>`

Upload debug information files to Sentry

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <path...>` | [&lt;org&gt;/&lt;project&gt;] &lt;file or directory&gt;... to scan |

**Flags:**
- `-t, --type <value>... - Only upload files of this type (repeatable): dsym, elf, pe, pdb, portablepdb, wasm, breakpad, sourcebundle, jvm, dxil`
- `--id <value>... - Only upload the object with this debug id (repeatable)`
- `--require-all - Fail if any --id value was not found among scanned files`
- `--no-debug - Do not upload files whose only feature is debug/symbol info`
- `--no-unwind - Do not upload files whose only feature is unwind info`
- `--no-sources - Do not upload files whose only feature is source info`
- `--include-sources - Build and upload a source bundle for each file with debug info`
- `--il2cpp-mapping - Compute and upload Unity IL2CPP line mappings for each scanned file`
- `--derived-data - Also scan Xcode's DerivedData folder (macOS only)`
- `--no-zips - Do not scan inside .zip archives`
- `--no-upload - Scan and print what would be uploaded without uploading`
- `--wait[=<value>] - Wait for the server to fully process the uploaded files, up to the given seconds (default: 300, 0 = no limit; on in CI)`
- `--no-wait - Exit once Sentry accepts the upload, even in CI`

**Examples:**

```bash
# Upload debug information files (scans directories recursively)
sentry debug-files upload ./build

# Upload to a given org and project
sentry debug-files upload my-org/my-project ./build

# Attach a source bundle to each file
sentry debug-files upload ./libexample.so --include-sources

# Scan a .zip archive in place
sentry debug-files upload ./symbols.zip

# Skip .zip archives
sentry debug-files upload ./build --no-zips

# Upload only dSYMs and wait for server-side processing
sentry debug-files upload ./dsyms --type dsym --wait

# Wait up to ten minutes for processing
sentry debug-files upload ./dsyms --wait=600

# Fail unless the requested debug ID is found
sentry debug-files upload ./build --id <debug-id> --require-all

# Unity: upload IL2CPP line mappings
sentry debug-files upload ./build --il2cpp-mapping

# Unity: upload IL2CPP line mappings with referenced C# sources
sentry debug-files upload ./build --il2cpp-mapping --include-sources

# Preview what would be uploaded (no credentials needed)
sentry debug-files upload ./build --no-upload

# Scan Xcode's DerivedData without uploading
sentry debug-files upload --derived-data --no-upload
```

### `sentry debug-files print-sources <path>`

List the source files a debug file references

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<path>` | Path to the debug information file |

**Examples:**

```bash
# List the source files a debug file references (and whether they're available)
sentry debug-files print-sources ./libexample.so

# Output the list as JSON
sentry debug-files print-sources ./app.pdb --json
```

### `sentry debug-files bundle-sources <path>`

Bundle a debug file's source files for source context

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<path>` | Path to the debug information file |

**Flags:**
- `-o, --output <value> - Output path for the source bundle ZIP (default: <path>.src.zip)`

**Examples:**

```bash
# Bundle a debug file's referenced source files (run on the build machine)
sentry debug-files bundle-sources ./libexample.so

# Write the bundle to a specific path
sentry debug-files bundle-sources ./app.pdb --output ./app.src.zip
```

### `sentry debug-files bundle-jvm <path>`

Create a JVM source bundle for source context

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<path>` | Directory containing JVM source files |

**Flags:**
- `-o, --output <value> - Output directory for the bundle ZIP`
- `-d, --debug-id <value> - Debug ID (UUID) to stamp on the bundle`
- `-e, --exclude <value>... - Additional directory names to exclude (repeatable)`

**Examples:**

```bash
# Bundle JVM sources with a debug ID
sentry debug-files bundle-jvm --output ./out --debug-id <uuid> ./src

# Exclude additional directories
sentry debug-files bundle-jvm --output ./out --debug-id <uuid> --exclude generated --exclude build-tools ./src

# Output as JSON
sentry debug-files bundle-jvm --output ./out --debug-id <uuid> --json ./src
```

### `sentry debug-files proguard upload [<org>/<project>] <path...>`

Upload ProGuard/R8 mapping files to Sentry

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <path...>` | [&lt;org&gt;/&lt;project&gt;] &lt;mapping file&gt;... |

**Flags:**
- `-u, --uuid <value> - Force a specific UUID instead of computing from file content (only valid with a single file)`
- `--no-upload - Compute and print UUIDs without uploading (dry-run)`
- `--require-one - Require at least one mapping file (error if none provided)`
- `--write-properties <value> - Write the mapping UUIDs to this Java properties file as io.sentry.ProguardUuids`

**Examples:**

```bash
# Upload a ProGuard/R8 mapping file
sentry debug-files proguard upload ./app/build/outputs/mapping/release/mapping.txt

# Upload multiple mapping files
sentry debug-files proguard upload mapping-release.txt mapping-debug.txt

# Upload to a given org and project
sentry debug-files proguard upload my-org/my-project mapping.txt

# Validate without uploading
sentry debug-files proguard upload mapping.txt --no-upload

# Fail if no mapping files are found (useful in CI)
sentry debug-files proguard upload ./mapping/ --require-one

# Upload with an explicit UUID
sentry debug-files proguard upload mapping.txt --uuid 5db7294d-87fc-5726-a5c0-4a90679657a5
```

### `sentry debug-files proguard uuid <path>`

Compute the UUID for a ProGuard mapping file

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<path>` | Path to the ProGuard mapping file |

**Examples:**

```bash
# Compute the UUID for a ProGuard/R8 mapping file
sentry debug-files proguard uuid ./app/build/outputs/mapping/release/mapping.txt

# Output as JSON (includes the file path)
sentry debug-files proguard uuid mapping.txt --json
```

### `sentry debug-files dart-symbol-map upload [<org>/<project>] <path>`

Upload a Dart/Flutter symbol map to Sentry

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] <path>` | [&lt;org&gt;/&lt;project&gt;] &lt;dart symbol map JSON file&gt; |

**Flags:**
- `-d, --debug-id <value> - Debug ID (UUID) from the companion native debug file`
- `--no-upload - Validate the file without uploading (dry-run)`

**Examples:**

```bash
# Upload a Dart symbol map with a debug ID
sentry debug-files dart-symbol-map upload --debug-id 12345678-1234-1234-1234-123456789abc mapping.json

# Validate without uploading
sentry debug-files dart-symbol-map upload --debug-id 12345678-1234-1234-1234-123456789abc mapping.json --no-upload

# Output as JSON
sentry debug-files dart-symbol-map upload --debug-id 12345678-1234-1234-1234-123456789abc mapping.json --json
```

### `sentry debug-files wasm split <input>`

Add build ids to WebAssembly modules and split out debug data

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<input>` | Path to the wasm file |

**Flags:**
- `-o, --out <value> - Path to the output wasm file (default: modify input in place)`
- `-d, --debug-out <value> - Path to the output debug wasm file (default: debug data stays in the input)`
- `--strip[=<value>] - Strip debug info (default), symbol names, or all from the file`
- `--no-strip - Keep debug info and symbol names in the file (the default)`
- `-q, --quiet - Do not print the build id`
- `--build-id <value> - Explicit build id to use, as a UUID`
- `--external-dwarf-url <value> - URL for browsers to fetch the separate DWARF debug symbol file`

**Examples:**

```bash
# Add a build ID to a module in place and print it
sentry debug-files wasm split app.wasm

# Capture the build ID for a later upload
BUILD_ID=$(sentry debug-files wasm split app.wasm)

# Split debug data into a companion and ship a stripped binary
sentry debug-files wasm split app.wasm --debug-out app.debug.wasm --strip

# Also drop function names from the shipped binary
sentry debug-files wasm split app.wasm -d app.debug.wasm --strip=all

# Point browsers at a companion served from a CDN
sentry debug-files wasm split app.wasm -o dist/app.wasm -d dist/app.debug.wasm --strip --external-dwarf-url https://cdn.example.com/debug/app.debug.wasm
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
