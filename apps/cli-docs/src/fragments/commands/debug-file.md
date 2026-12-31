

## Notes on `find`

- `--no-well-known` skips Xcode's `DerivedData`, and `--no-cwd` skips the current
  directory. Directories are searched recursively.
- Restrict the search with `--type`/`-t` (repeatable): `dsym`, `elf`, `pe`,
  `pdb`, `portablepdb`, `sourcebundle`, `breakpad`, `proguard`, `jvm`.
- A debug identifier must match exactly, including any PE/PDB age suffix. A
  Breakpad symbol file is listed when it matches, but does **not** satisfy the
  request (the id is still reported as missing).

## Important Notes

- Object files are parsed in-process, by a bundled `symbolic` WASM module.
- `check` calls a file unusable for symbolication when it has no debug id or no
  useful features.
- `check` also reads a WebAssembly source map (`<name>.wasm.map`). It's unusable
  only when Sentry would reject the upload: not version 3, an index map, or no
  mappings. A map without a `debugId` is fine, because the upload commands write
  the module's id into it.
- `print-sources` always exits zero on a file it can parse.
- `bundle-sources` writes to `<path>.src.zip` by default, and writes nothing when
  it finds no sources.
- `upload` applies its filters to files inside `.zip` archives too. `--no-debug`,
  `--no-unwind`, and `--no-sources` drop files whose only useful feature is the
  named one.
- `upload` skips a file that is larger than the server accepts, with a warning. It
  also skips a file whose header names a debug format but that fails to parse,
  and fails when that leaves nothing to upload.
- `<project>` as the target of an upload is looked up in `SENTRY_ORG`'s
  organization when that is set. `--no-upload` reads the target without looking
  it up.
- `upload` shows its progress while it runs. On a terminal, the chunk upload
  draws an in-place byte bar and `--wait` an in-place count of processed files,
  and a line on stderr records each finished step. Elsewhere, such as in CI,
  stderr gets plain lines instead, with the bytes uploaded at each 10% step.
  `--json` turns progress off, and `SENTRY_LOG_LEVEL=warn` hides the lines.
- WebAssembly source maps let Sentry symbolicate WASM frames without DWARF.
  Emscripten's `-gsource-map` and dart2wasm write them. Maps of modules inside a
  `.zip` are not picked up.
- Upload a JVM bundle separately via `sentry debug-file upload --type jvm`.
- Compiled shaders (`.dxil` files from an Unreal Engine cook) are uploaded as
  `dxil` debug files, which let Sentry name the shader that caused a GPU crash.
  If the Sentry Unreal plugin wrote a `sentry-shader-manifest.tsv` next to them,
  the shader hash and group from that manifest are uploaded as well.
- Supported JVM source file extensions: `.java`, `.kt`, `.scala`, `.sc`,
  `.groovy`, `.gvy`, `.gy`, `.gsh`, `.clj`, `.cljc`
- Build output directories (`build/`, `target/`, `out/`, `bin/`) are
  automatically excluded unless they appear under a `src/` ancestor.
- Source-set prefixes (e.g., `src/main/java/`) are stripped to produce
  package-relative paths matching JVM stack traces.

## Notes on `proguard`

- Sentry uses the UUID to associate a mapping with obfuscated Android stack
  traces.
- The UUID matches the one computed by the legacy `sentry-cli proguard uuid`
  command byte-for-byte.

## Notes on `wasm split`

- The flags, behaviour, and output match those of Symbolicator's `wasm-split`.
- `--quiet` prints nothing. It cannot be combined with `--json`.
- Rewriting an existing build id would orphan debug files uploaded against it, so
  `--build-id` applies only when the module has none.
- Expect the debug companion to be about the size of the input.
- `--strip` takes what to drop, attached with `=`: `debug` (the default, DWARF
  debug info), `names` (the `name` section), or `all`. A bare `--strip` means
  `debug`, as in the Rust tool, and never takes the next word as its value.
  `--no-strip` keeps everything, which is also what happens with neither flag.
  The Rust tool's `--strip-names` still works and means `--strip=names`.
- `external_debug_info` is written when `--external-dwarf-url` is given, or
  else from the basename of `--debug-out`. A bare filename resolves relative to
  the main wasm file, which is how Emscripten reads it.
- The file is **left untouched when nothing changed** — no new build id, no
  stripping, no `external_debug_info` — so reruns do not disturb build caches.
