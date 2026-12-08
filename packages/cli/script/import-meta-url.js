// Shim for import.meta.url in CommonJS bundles.
// This file is injected by esbuild during bundling and provides a CJS-compatible
// replacement for import.meta.url, which is undefined in CommonJS context.
// The build script defines `import.meta.url` to be replaced with `import_meta_url`.
//
// A bundler that inlines the package into an ES module has no `__filename`.
// Files next to the chunks, such as `dist/vendor/`, are not there either, so
// the root URL only keeps the module loadable.
export const import_meta_url =
  typeof __filename === "undefined"
    ? "file:///"
    : require("node:url").pathToFileURL(__filename).href;
