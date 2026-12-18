/**
 * Output schemas of the `sentry sourcemap` commands.
 */

import {
  array,
  boolean,
  description,
  number,
  object,
  optional,
  picklist,
  pipe,
  string,
} from "valibot";

/** `sourcemap inject`. */
export const SourcemapInjectOutputSchema = object({
  modified: pipe(
    number(),
    description("Files and WebAssembly modules changed (or that would be)"),
  ),
  skipped: pipe(number(), description("Files and modules left as they were")),
  files: pipe(
    array(
      object({
        jsPath: string(),
        mapPath: optional(string()),
        injected: boolean(),
        debugId: string(),
        skipReason: optional(picklist(["hermes_bytecode"])),
      }),
    ),
    description(
      "Each JavaScript file: its path, its source map's path, whether it got a debug ID, the debug ID (empty when none), and why it has none",
    ),
  ),
  wasm: pipe(
    array(
      object({
        path: string(),
        stamped: boolean(),
        skipped: optional(string()),
      }),
    ),
    description(
      "Each WebAssembly module with a source map: whether it got a build ID, or why it was left alone",
    ),
  ),
});

/** `sourcemap resolve`. */
export const SourcemapResolveOutputSchema = object({
  total: pipe(number(), description("JavaScript files scanned")),
  resolved: pipe(
    number(),
    description("Files whose source map was found: a file, inline, or remote"),
  ),
  withDebugId: pipe(number(), description("Files with a debug ID")),
  files: pipe(
    array(
      object({
        path: string(),
        mapPath: optional(string()),
        sourceMappingUrl: optional(string()),
        inline: boolean(),
        remote: boolean(),
        debugId: optional(string()),
      }),
    ),
    description(
      "Each file, relative to the directory: its source map, sourceMappingURL, whether that is inline or remote, and its debug ID",
    ),
  ),
});

/** `sourcemap upload`. */
export const SourcemapUploadOutputSchema = object({
  org: pipe(
    optional(string()),
    description("Organization slug; absent when --allow-empty found nothing"),
  ),
  project: pipe(
    optional(string()),
    description("Project slug; absent when --allow-empty found nothing"),
  ),
  release: pipe(optional(string()), description("Release, when given")),
  dist: pipe(optional(string()), description("Distribution, when given")),
  filesUploaded: pipe(
    number(),
    description("JavaScript files uploaded with their source maps"),
  ),
  wasmModulesUploaded: pipe(
    number(),
    description("WebAssembly modules uploaded with their source maps"),
  ),
});

/** Fields both React Native build steps write. */
const reactNativeUpload = {
  debugId: pipe(
    optional(string()),
    description("Debug ID of the bundle; absent for Hermes without one"),
  ),
  release: pipe(optional(string()), description("Release uploaded to")),
  dist: pipe(
    optional(array(string())),
    description("Distributions uploaded to"),
  ),
  uploads: pipe(number(), description("Uploads made, one per distribution")),
};

/** `sourcemap react-native gradle`. */
export const SourcemapReactNativeGradleOutputSchema = object({
  bundle: pipe(string(), description("JavaScript bundle uploaded")),
  sourcemap: pipe(string(), description("Source map uploaded")),
  ...reactNativeUpload,
});

/** `sourcemap react-native xcode`. */
export const SourcemapReactNativeXcodeOutputSchema = object({
  mode: pipe(
    picklist(["debug", "fetch", "wrap"]),
    description(
      "debug: ran the build script and uploaded nothing; fetch: fetched the source map from the packager; wrap: ran the build and uploaded its source map",
    ),
  ),
  bundle: pipe(optional(string()), description("JavaScript bundle uploaded")),
  sourcemap: pipe(optional(string()), description("Source map uploaded")),
  ...reactNativeUpload,
});
