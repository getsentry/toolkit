

## Notes on `wasm-upload`

- For each module carrying inline DWARF it injects a `build_id` (if absent),
  writes a `<stem>.<build_id>.debug.wasm` companion retaining the Code section
  and DWARF, strips the `.debug_*` sections from the deployable module **in
  place**, and points it at the companion via `external_debug_info`. Your build
  artifact keeps its path; only the companion is new.
- The companion must keep the Code section — DWARF addresses are relative to it,
  so a companion without it cannot be symbolicated.
- Modules without DWARF are still stamped with a `build_id` and reported with a
  warning rather than failing the run. Sentry matches a frame to its debug file
  by `build_id`, so stamping now keeps symbolication possible later.
- Name/symtab-only modules are not uploaded: the `name` section stays in the
  deployable module and runtimes read function names from it directly, so a
  debug file built from one adds nothing to the stack trace.
- The command is idempotent.
- In CI the command waits up to five minutes for Sentry to process the
  companions and exits with an error if processing fails; elsewhere it exits
  once Sentry accepts the upload. `--wait` or `--no-wait` overrides that,
  `--wait=<seconds>` changes the limit and `--wait=0` waits with no limit.
- `--require-dwarf` exits non-zero when any scanned module lacks DWARF, which is
  the flag to use in CI. A module whose `external_debug_info` names a companion
  that cannot be found fails the gate too, since its debug info is unreachable.
- An `external_debug_info` pointer is followed only into the scanned paths, the
  module's own directory, or `--out-dir`. A pointer anywhere else is treated
  like a remote URL. Re-runs need the same `--out-dir` as the first run to find
  the companions it wrote.
- Two modules with the same file name and `build_id` would write the same
  companion into `--out-dir`. The first one scanned is prepared, and the rest
  are skipped with a warning and keep their DWARF.
- Directory scans skip `node_modules` and version-control directories, and do
  not follow symlinks.
- Stripping changes the deployable module's bytes, so content-hashed file names
  and SRI or integrity manifests produced before the run go stale. Run the
  command before the step that hashes your build output.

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
  are skipped with a warning). BCSymbolMap resolution (the legacy
  `--symbol-maps` flag) is intentionally unsupported — it only applies to Apple
  Bitcode, which Apple has deprecated and the App Store no longer accepts. Use
  the legacy Rust `sentry-cli` if you still need it.
- `upload` shows its progress while it runs. On a terminal, the chunk upload
  draws an in-place byte bar and `--wait` an in-place count of processed files,
  and a line on stderr records each finished step. Elsewhere, such as in CI,
  stderr gets plain lines instead, with the bytes uploaded at each 10% step.
  `--json` turns progress off, and `SENTRY_LOG_LEVEL=warn` hides the lines.
- Managed .NET PE assemblies that embed a Portable PDB have it extracted and
  uploaded automatically as a separate `<name>.pdb` debug file (no flag needed).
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
