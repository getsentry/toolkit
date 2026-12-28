

## Important Notes

- An IPA is converted to an XCArchive layout for upload.
- Repeat `--dsym` for several inputs. Symlinks, unsafe ZIP paths, checksum
  mismatches, empty bundles, and duplicate bundle names are rejected. IPA and
  dSYM contents are streamed from disk.
- The macOS arm64 standalone binary expands iOS `.car` asset catalogs on macOS
  13, 14, 15, and 26. It adds the legacy `ParsedAssets/` manifest and decoded
  images for per-asset size analysis and image optimization insights. XCArchive
  symlinks and Unix file permissions are preserved.
- Multiple paths may be uploaded at once; the command exits non-zero if any
  build fails to upload.
- Git metadata (commit, branch, PR number, repo) is **auto-collected in CI**
  (GitHub Actions env vars + the local git repo). Use `--no-git-metadata` to
  disable it, `--force-git-metadata` to collect outside CI, or the explicit
  `--head-sha` / `--base-sha` / `--head-ref` / `--base-ref` / `--pr-number` /
  `--vcs-provider` / `--head-repo-name` / `--base-repo-name` flags to override.
- `build download` needs an installable build. Builds that are still processing — or that have
  no downloadable artifact — cannot be downloaded.
- The organization is resolved from `--org`, `SENTRY_ORG`, config defaults, or a
  detected DSN.
