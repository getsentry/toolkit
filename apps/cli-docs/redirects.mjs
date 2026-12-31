// Pages of commands that moved into a group, split up, or were renamed. Other
// docs, such as docs.sentry.io, link to them. vercel/build-output.mjs redirects
// them on the site, and Astro's HTML redirect pages cover the dev server.
export const redirects = {
  "/commands/code-mappings": "/commands/code-mapping/",
  "/commands/explore": "/explore-queries/",
  "/commands/dart-symbol-map":
    "/commands/debug-file/#sentry-debug-file-dart-symbol-map-upload-orgproject-path",
  "/commands/debug-files": "/commands/debug-file/",
  "/commands/proguard":
    "/commands/debug-file/#sentry-debug-file-proguard-upload-orgproject-path",
  "/commands/react-native": "/commands/sourcemap/#react-native-build-steps",
  "/commands/snapshots": "/commands/snapshot/",
  "/commands/wasm-split": "/commands/debug-file/#sentry-debug-file-wasm-split-input",
};
