Debug files for `test/lib/dif/probe.test.ts`, copied from getsentry/symbolic's
`symbolic-testutils/fixtures`:

| File                                       | Source                           | Covers                                       |
| ------------------------------------------ | -------------------------------- | -------------------------------------------- |
| `CrashWithException.pdb`                   | `windows/CrashWithException.pdb` | PDB GUID, ages, and machine type             |
| `arm32_debuginfo`, `arm32_executable`      | `linux/arm32/empty-eh-frame/*`   | ELF32, ARM, split debug info, empty eh_frame |
| `cfi_test`                                 | `linux/arm64/cfi_test`           | AArch64 executable                           |
| `dynsyms_only`                             | `linux/dynsyms_only`             | Symbols only in an SHT_DYNSYM section        |
| `elf_compressed_gnu`, `elf_compressed_shf` | `regression/elf_compressed_*`    | `.zdebug_*` and `SHF_COMPRESSED` sections    |
| `variables`                                | `linux/variables/variables`      | No build id: debug id from `.text`           |
