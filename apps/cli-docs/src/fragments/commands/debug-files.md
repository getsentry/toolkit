

## Notes on `find`

- `debug-files find` locates debug files **locally** by debug identifier — it
  makes no API calls. It searches Xcode's `DerivedData` (for dSYMs, unless
  `--no-well-known`), the current directory (unless `--no-cwd`), and any
  `--path`/`-p` directories, recursively.
- Restrict the search with `--type`/`-t` (repeatable): `dsym`, `elf`, `pe`,
  `pdb`, `portablepdb`, `sourcebundle`, `breakpad`, `proguard`, `jvm`.
- A debug identifier must match exactly, including any PE/PDB age suffix. A
  Breakpad symbol file is listed when it matches, but does **not** satisfy the
  request (the id is still reported as missing).
- Exits non-zero if any requested identifier could not be located.

## Important Notes

- `check`, `print-sources`, `bundle-sources`, and `bundle-jvm` are **local-only**
  — they make no network requests. They parse object files in-process
  (Mach-O/dSYM, ELF, PE/PDB, Portable PDB, WebAssembly, Breakpad, source bundles)
  via a bundled `symbolic` WASM module.
- `check` exits non-zero if the file is not usable for symbolication (no debug
  id or no useful features).
- `print-sources` lists the source files each object references, reporting for
  each whether the source is embedded in the debug file, available via a source
  link, or present on the local disk. It is a read-only preview of what
  `bundle-sources` would collect and always exits zero on a parseable file.
- `bundle-sources` reads source files from the paths recorded in the debug info,
  so it is normally run on the build machine right after compiling. Referenced
  files that are not present locally are skipped; it exits non-zero (writing
  nothing) when none are found. The bundle defaults to `<path>.src.zip` and is
  uploaded via `sentry debug-files upload`.
- `upload` scans each path (files or directories, walked recursively) for
  native debug information files, parses them in-process, and uploads matching
  files via the chunk-upload protocol. Use `--type`/`--id` to restrict which
  files are sent, `--no-debug`/`--no-unwind`/`--no-sources` to drop files whose
  only useful feature is the named one, and `--include-sources` to attach a
  source bundle per file. `.zip` archives are scanned in place by default (their
  entries run through the same filters; nested archives are not recursed) — pass
  `--no-zips` to skip them. `--derived-data` additionally scans Xcode's
  `~/Library/Developer/Xcode/DerivedData` folder (macOS only). `--no-upload`
  previews the selection without credentials. In CI the command waits up to five
  minutes for server-side processing and exits non-zero if any file fails;
  elsewhere it exits once Sentry accepts the upload. `--wait` or `--no-wait`
  overrides that, `--wait=<seconds>` changes the limit and `--wait=0` waits with
  no limit. `--require-all`
  fails if a requested `--id` was not found. The server-advertised maximum file
  size and maximum processing wait are honored automatically (oversized files
  are skipped with a warning). A file whose header names a debug format but
  that fails to parse is skipped with a warning, and the command fails when
  that leaves nothing to upload. BCSymbolMap resolution (the legacy
  `--symbol-maps` flag) is intentionally unsupported — it only applies to Apple
  Bitcode, which Apple has deprecated and the App Store no longer accepts. Use
  the legacy Rust `sentry-cli` if you still need it.
- `upload`, `proguard upload`, and `dart-symbol-map upload` take the target as
  an optional first argument: `<org>/<project>`, or `<project>` to search for
  it (in `SENTRY_ORG`'s org when that is set). A first argument that is an
  existing file or directory is always a path, and one that is neither a path
  nor a project fails. Without a target, the org and project come from
  `SENTRY_ORG`/`SENTRY_PROJECT`, `.sentryclirc`, defaults, or a DSN.
  `--no-upload` reads the target without looking it up.
- `upload` shows its progress while it runs. On a terminal, the chunk upload
  draws an in-place byte bar and `--wait` an in-place count of processed files,
  and a line on stderr records each finished step. Elsewhere, such as in CI,
  stderr gets plain lines instead, with the bytes uploaded at each 10% step.
  `--json` turns progress off, and `SENTRY_LOG_LEVEL=warn` hides the lines.
- Managed .NET PE assemblies that embed a Portable PDB have it extracted and
  uploaded automatically as a separate `<name>.pdb` debug file (no flag needed).
- A WebAssembly module's source map, `<name>.wasm.map` next to the module
  (where Emscripten's `-gsource-map` and dart2wasm write it), is uploaded
  automatically as a separate debug file with the module's debug id, so Sentry
  can symbolicate WASM frames without DWARF. The module needs a build id; add
  one with `sentry debug-files wasm split`. Maps of modules inside a `.zip` are
  not picked up.
- `--il2cpp-mapping` computes Unity IL2CPP C++→C# line mappings from each file's
  referenced generated C++ sources and uploads them as separate `il2cpp` debug
  files. Combine with `--include-sources` to also bundle the referenced C#
  source files.
- Upload a JVM bundle separately via `sentry debug-files upload --type jvm`.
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

- The UUID is **deterministically derived from the mapping file contents** —
  identical files always produce the same UUID. This is the same value
  Sentry uses to associate a mapping with obfuscated Android stack traces.
- This matches the UUID computed by the legacy `sentry-cli proguard uuid`
  command byte-for-byte.

## Notes on `dart-symbol-map`

- The `--debug-id` flag is **required** — it associates the map with a native
  debug file (dSYM/ELF). The sentry-dart-plugin extracts this automatically.
- The mapping file must be a **JSON array of strings** with an even number of
  entries (alternating obfuscated/original name pairs).
- Supported on Sentry SaaS and self-hosted >= 25.8.0.

## Notes on `wasm split`

- This is a **drop-in replacement for Symbolicator's `wasm-split` binary** —
  same flags, same behaviour, same output.
- **Only the build id is printed**, as lowercase hex, so it can be captured in
  a shell variable. Pass `--quiet` to print nothing. `--quiet` cannot be
  combined with `--json`.
- A build id the module **already carries is reused**. Rewriting it would
  orphan debug files uploaded against the old one. `--build-id` applies only
  when the module has none.
- The debug companion is a **complete copy** of the module, captured before
  stripping. DWARF offsets are relative to the code section, so a companion
  missing it cannot be symbolicated. Expect it to be about the size of the
  input.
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
