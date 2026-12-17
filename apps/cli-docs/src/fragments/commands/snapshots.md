

## Important Notes

- `snapshots upload` scans a folder for PNG/JPEG images (skipping hidden files),
  uploads each to Sentry's object store — images already present are skipped by
  content hash — and creates a snapshot. **Sentry SaaS only.** A companion
  `<image>.json` sidecar adds per-image metadata; `--all-image-file-names`
  (or `--all-image-file-names-file`) lists the full suite for selective uploads.
  Each image must be at most 40,000,000 pixels. Git metadata is auto-collected
  in CI (see `build upload`); a `--pr-number` requires a resolvable base SHA.
- `snapshots diff` compares two local image directories (PNG/JPEG) perceptually
  — anti-aliasing aware, with a per-pixel `--threshold` (0.0–1.0) — and writes a
  PNG diff mask per changed image. It makes **no network requests**. Use
  `--fail-on-diff` to exit non-zero when any images changed/added/removed, and
  `--selective` to treat images missing from head as skipped rather than removed.
- `snapshots download` fetches baseline snapshot images from Sentry's preprod
  system and extracts them to a local directory. **Sentry SaaS only.**
- Name the snapshot as a positional: a numeric snapshot ID downloads that
  snapshot, and anything else is an app ID whose latest baseline is
  downloaded. `--branch` picks the baseline's branch and cannot be used with a
  snapshot ID.
- With org auth tokens, an app ID needs a project, from `SENTRY_PROJECT` or the
  default project.
- If the downloadable archive has not been built yet, the command triggers a
  build and waits for it (up to 5 minutes).
- Images are extracted to `./snapshots-base/` by default; override with
  `--output`.
- The organization is resolved from `--org`, `SENTRY_ORG`, config defaults, or a
  detected DSN.
