// Pages of commands that moved into a group, split up, or were renamed. Other
// docs, such as docs.sentry.io, link to them. Astro builds an HTML redirect
// page for each, and vercel/build-output.mjs redirects Markdown requests for
// them.
export const redirects = {
  "/commands/code-mappings": "/commands/code-mapping/",
  "/commands/explore": "/explore-queries/",
  "/commands/dart-symbol-map":
    "/commands/debug-file/#sentry-debug-file-dart-symbol-map-upload-path",
  "/commands/debug-files": "/commands/debug-file/",
  "/commands/proguard": "/commands/debug-file/#sentry-debug-file-proguard-upload-path",
  "/commands/react-native": "/commands/sourcemap/#react-native-build-steps",
  "/commands/snapshots": "/commands/snapshot/",
  "/commands/wasm-split": "/commands/debug-file/#sentry-debug-file-wasm-split-input",
};
