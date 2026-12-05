

## Debug ID injection

`sentry sourcemap inject` is a purely local file operation — it does not make any API calls and does not require authentication. You can run it in CI before authenticating.

Existing debug IDs from JavaScript comments or sourcemaps are preserved. If a
bundler emits an ID without Sentry's runtime registration snippet, `inject`
adds the snippet and adjusts the sourcemap mappings. Bundles that already
register their ID are left unchanged. A bundle that registers an ID at runtime
but has no comment and no sourcemap ID keeps that ID, and `inject` writes it to
the comment and the sourcemap. `sourcemap upload` applies the same injection by
default, unless `--no-rewrite` is passed. With `--no-rewrite`, files upload
unchanged, along with any debug IDs they already carry, including one they only
register at runtime.
Binary bundles with an existing debug ID in their sourcemap are left unchanged.

## Resolving sourcemap linkage

Use `sentry sourcemap resolve` to debug why `sentry sourcemap upload` may
not find the expected sourcemaps. It is read-only and never modifies files.
For each JavaScript file, it reports whether the companion `.map` was located
(by convention or via a `sourceMappingURL` directive), whether the map is inline
(`data:` URL) or remote, and whether a Sentry debug ID is present.

## Error handling

Both `sentry sourcemap inject` and `sentry sourcemap upload` exit with an
error if zero JS + sourcemap pairs are discovered in the target
directory. The `upload` target can also be a glob such as `'.next/static/**'`;
a path that exists as a directory is used as-is. This catches silent bundler misconfigurations — the most
common cause is a bundler that isn't emitting `.map` files:

```
# Vite / Astro: set `vite.build.sourcemap: "hidden"` (Astro 5) or
# `vite.environments.client.build.sourcemap: "hidden"` (Astro 6+).

# webpack: set `devtool: "hidden-source-map"`.

# esbuild: set `sourcemap: true` or `sourcemap: "linked"`.

# Next.js: remove `productionBrowserSourceMaps: false` from next.config
# (`withSentryConfig` turns it on), or set `sourcemaps.disable: true` in
# `withSentryConfig` to skip the upload. For `.next/server`, check that a
# custom `webpack()` doesn't set `config.devtool` and that
# `experimental.serverSourceMaps` isn't `false`.
```

For CI steps that may run against legitimately-empty directories (e.g.,
library-only repos, conditional release skips), pass `--allow-empty` to
suppress the error. With `--allow-empty`, `sourcemap upload` also skips a
directory that does not exist and names it in the output.

Sentry processes an upload after it accepts it, and processing can still
fail. In CI, `sentry sourcemap upload` waits up to five minutes for
processing to finish and exits with an error if it fails or times out.
Outside CI it exits once Sentry accepts the upload. Pass `--wait` or
`--no-wait` to choose, and `--wait=<seconds>` to change the limit
(`--wait=0` waits with no limit). Attach the value with `=`: `--wait 600`
reads `600` as the directory.
