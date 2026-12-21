/**
 * esbuild plugin for the `with { type: "text" }` import attribute (esbuild
 * only supports `json`): intercepts the import, reads the file, and
 * default-exports its contents as a string (e.g. the grep worker source).
 *
 * Used by `script/build.ts` (single-file executable) and
 * `script/bundle.ts` (CJS library bundle).
 */

import { readFileSync } from "node:fs";
import { relative, resolve as resolvePath, sep } from "node:path";
import type { Plugin } from "esbuild";

const TEXT_IMPORT_NS = "text-import";
const ANY_FILTER = /.*/;

const GREP_WORKER_SOURCE_RE = /grep-worker-source\.(js|ts)$/;

export const textImportPlugin: Plugin = {
  name: "text-import",
  setup(build) {
    const workingDir = build.initialOptions.absWorkingDir ?? process.cwd();
    const modulePath = (dir: string, file: string) =>
      relative(workingDir, resolvePath(dir, file)).split(sep).join("/");
    // Intercept grep-worker-source.ts — replace with inlined grep-worker.js
    // content so the compiled binary doesn't need the file on disk.
    build.onResolve({ filter: GREP_WORKER_SOURCE_RE }, (args) => ({
      path: modulePath(args.resolveDir, "grep-worker.js"),
      namespace: TEXT_IMPORT_NS,
    }));

    build.onResolve({ filter: ANY_FILTER }, (args) => {
      if (args.with["type"] === "text") {
        return {
          path: modulePath(args.resolveDir, args.path),
          namespace: TEXT_IMPORT_NS,
        };
      }
      return null;
    });
    build.onLoad({ filter: ANY_FILTER, namespace: TEXT_IMPORT_NS }, (args) => {
      const content = readFileSync(resolvePath(workingDir, args.path), "utf-8");
      return {
        contents: `export default ${JSON.stringify(content)};`,
        loader: "js",
      };
    });
  },
};
