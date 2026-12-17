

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

Hermes bytecode bundles are never modified, since adding JavaScript to them
would make the app crash on launch. Their debug ID comes from the Sentry React
Native Metro plugin, which adds it before Hermes compiles the bundle. Without
one, `inject` skips the bundle and reports why, and `upload` uploads the bundle
and its sourcemap without a debug ID and warns. Events then match them by
release and dist only. Without `--release` nothing can match the upload, and
the warning says so.

## WebAssembly

A WebAssembly module with its source map next to it, `<name>.wasm.map`
(where Emscripten's `-gsource-map` and dart2wasm write it), needs no flag.
`sourcemap upload` sends the module and the map as debug files, the same way
`debug-files upload` does, because Sentry symbolicates WASM frames in its native
pipeline rather than from artifact bundles.

Sentry matches a WASM frame to the module by the module's build id. A module
without one gets a random build id from `sourcemap inject`, or from `sourcemap
upload` unless `--no-rewrite` is passed. The id is appended after the module's
other sections, so the source map's offsets stay valid. As with JavaScript
debug IDs, the module you deploy must carry the id, so run `inject` (or
`upload`) before deploying it. A module that already has a build id keeps it.

## Target

`sentry sourcemap upload my-org/my-project ./dist` uploads to that project.
The target is optional: a lone argument is always the directory, so
`sourcemap upload dist --allow-empty` never looks up a project named `dist`.
Without a target, the org and project come from `SENTRY_ORG`/`SENTRY_PROJECT`,
`.sentryclirc`, defaults, or a DSN.

## Resolving sourcemap linkage

Use `sentry sourcemap resolve` to debug why `sentry sourcemap upload` may
not find the expected sourcemaps. It is read-only and never modifies files.
For each JavaScript file, it reports whether the companion `.map` was located
(by convention or via a `sourceMappingURL` directive), whether the map is inline
(`data:` URL) or remote, and whether a Sentry debug ID is present.

## Error handling

Both `sentry sourcemap inject` and `sentry sourcemap upload` exit with an
error if zero JS + sourcemap pairs are discovered in the target
directory. This catches silent bundler misconfigurations — the most
common cause is a bundler that isn't emitting `.map` files:

```
# Vite / Astro: set `vite.build.sourcemap: "hidden"` (Astro 5) or
# `vite.environments.client.build.sourcemap: "hidden"` (Astro 6+).

# webpack: set `devtool: "hidden-source-map"`.

# esbuild: set `sourcemap: true` or `sourcemap: "linked"`.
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

## React Native build steps

`sourcemap react-native gradle` and `sourcemap react-native xcode` upload the
bundle and sourcemap from the Android and iOS build of a React Native app. The
React Native SDK's build scripts call them.

### Xcode build step (`sourcemap react-native xcode`)

`sourcemap react-native xcode` runs inside an Xcode "Bundle React Native code
and images" build phase. It has three modes:

- **release build** — wraps the RN build script (standing in for
  `NODE_BINARY`/`HERMES_CLI_PATH`) to capture the produced bundle + sourcemap
  (including the Hermes combined sourcemap), then uploads them.
- **simulator build with `--allow-fetch`** — downloads the bundle + sourcemap
  from the running packager, then uploads.
- **debug build** — just runs the build script.

Release/distribution come from `SENTRY_RELEASE`/`SENTRY_DIST` or the app's
`Info.plist` (`<CFBundleIdentifier>@<CFBundleShortVersionString>+<CFBundleVersion>`),
unless `--no-auto-release` is set. When run outside an Xcode build phase the
release is discovered via `xcodebuild`; `--allow-xcode-infoplist-preprocessing`
enables `cc`-based `INFOPLIST_PREPROCESS` handling. Pass extra build-script
arguments after the flags.

### Notes on `react-native`

- `sourcemap react-native gradle` is normally invoked automatically by the
  [sentry-android-gradle-plugin](https://docs.sentry.io/platforms/react-native/sourcemaps/);
  you rarely run it by hand.
- It injects a debug ID into both the bundle and its sourcemap, then uploads
  them under the `~/<filename>` convention. Without `--release` the files are
  matched by debug ID; with `--release` they are also uploaded for each
  `--dist`.
- A Hermes bytecode bundle is never modified. It uploads with the debug ID the
  Sentry React Native Metro plugin added, or, like `sourcemap react-native
  xcode`, without one and with a warning. Events then match it by release and
  dist only, and without `--release` nothing can match it.
- In CI the commands wait up to five minutes for the server to finish
  processing the upload and exit non-zero if it fails; elsewhere they exit once
  Sentry accepts the upload. `--wait` or `--no-wait` overrides that,
  `--wait=<seconds>` changes the limit and `--wait=0` waits with no limit.
- Indexed/file RAM bundles (a pre-Hermes format that React Native has since
  deprecated) are not supported — use a plain or Hermes bundle.
