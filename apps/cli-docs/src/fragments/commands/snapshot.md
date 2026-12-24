

## Important Notes

- `snapshot upload` skips hidden files. `--all-image-file-names` (or
  `--all-image-file-names-file`) lists the full suite for selective uploads.
  Each image must be at most 40,000,000 pixels. Git metadata is auto-collected
  in CI (see `build upload`); a `--pr-number` requires a resolvable base SHA.
- `snapshot diff --fail-on-diff` exits non-zero when any image changed or was
  added or removed. `--selective` treats images missing from head as skipped
  rather than removed.
- `snapshot download --branch` picks the baseline's branch and cannot be used with
  a snapshot ID.
- If the downloadable archive has not been built yet, `snapshot download` triggers
  a build and waits for it (up to 5 minutes).
- Images are extracted to `./snapshots-base/` by default; override with
  `--output`.
- The organization is resolved from `--org`, `SENTRY_ORG`, config defaults, or a
  detected DSN.
