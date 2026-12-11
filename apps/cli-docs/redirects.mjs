// Pages of commands that moved into a group or split up. Other docs, such as
// docs.sentry.io, link to them. Astro builds an HTML redirect page for each,
// and vercel/build-output.mjs redirects Markdown requests for them.
export const redirects = {
  "/commands/explore": "/explore-queries/",
  "/commands/dart-symbol-map":
    "/commands/debug-files/#sentry-debug-files-dart-symbol-map-upload-path",
  "/commands/proguard": "/commands/debug-files/#sentry-debug-files-proguard-upload-path",
  "/commands/react-native": "/commands/sourcemap/#react-native-build-steps",
  "/commands/wasm-split": "/commands/debug-files/#sentry-debug-files-wasm-split-input",
};
