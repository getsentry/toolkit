

## Debug ID injection

`sentry sourcemap inject` is a purely local file operation — it does not make any API calls and does not require authentication. You can run it in CI before authenticating.

`inject` reads existing debug IDs from JavaScript comments and sourcemaps, and
adjusts the sourcemap mappings when it adds the runtime snippet. A bundle that
registers an ID at runtime but has no comment and no sourcemap ID keeps that ID,
and `inject` writes it to the comment and the sourcemap. `sourcemap upload`
applies the same injection by default. With `--no-rewrite`, files upload
unchanged, along with any debug IDs they already carry, including one they only
register at runtime.

Adding JavaScript to a Hermes bytecode bundle would make the app crash on launch,
so `inject` skips a bundle without a debug ID and reports why, and `upload`
uploads it and its sourcemap with a warning. Without `--release` nothing can
match such an upload.

## WebAssembly

Emscripten's `-gsource-map` and dart2wasm write the source map as
`<name>.wasm.map`, next to the module. `sourcemap upload` sends both as debug
files, because Sentry symbolicates WASM frames in its native pipeline rather than
from artifact bundles. The build id is appended after the module's other
sections, so the source map's offsets stay valid.

## Error handling

The most common reason for finding no sourcemaps is a bundler that isn't emitting
`.map` files:

```
# Vite / Astro: set `vite.build.sourcemap: "hidden"` (Astro 5) or
# `vite.environments.client.build.sourcemap: "hidden"` (Astro 6+).

# webpack: set `devtool: "hidden-source-map"`.

# esbuild: set `sourcemap: true` or `sourcemap: "linked"`.
```

`--allow-empty` is for CI steps that may run against empty directories, such as in
library-only repos or conditional release skips. `sourcemap upload` then also
skips a directory that does not exist, and names it in the output.

## React Native build steps

`sourcemap react-native gradle` and `sourcemap react-native xcode` upload the
bundle and sourcemap from the Android and iOS build of a React Native app. The
React Native SDK's build scripts call them.

### Xcode build step (`sourcemap react-native xcode`)

`sourcemap react-native xcode` runs inside an Xcode "Bundle React Native code
and images" build phase. In a release build, it stands in for
`NODE_BINARY`/`HERMES_CLI_PATH` in the RN build script, and also captures the
Hermes combined sourcemap.

The release from the app's `Info.plist` is
`<CFBundleIdentifier>@<CFBundleShortVersionString>+<CFBundleVersion>`.
`--allow-xcode-infoplist-preprocessing` enables `cc`-based
`INFOPLIST_PREPROCESS` handling. Pass extra build-script arguments after the
flags.