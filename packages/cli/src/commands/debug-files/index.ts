/**
 * sentry debug-files
 *
 * Route map for debug file commands.
 */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { bundleJvmCommand } from "./bundle-jvm.js";
import { bundleSourcesCommand } from "./bundle-sources.js";
import { checkCommand } from "./check.js";
import { dartSymbolMapRoute } from "./dart-symbol-map/index.js";
import { findCommand } from "./find.js";
import { printSourcesCommand } from "./print-sources.js";
import { proguardRoute } from "./proguard/index.js";
import { uploadCommand } from "./upload.js";
import { wasmSplitCommand } from "./wasm-split.js";

export const debugFilesRoute = buildRouteMap({
  routes: {
    check: checkCommand,
    find: findCommand,
    upload: uploadCommand,
    "print-sources": printSourcesCommand,
    "bundle-sources": bundleSourcesCommand,
    "bundle-jvm": bundleJvmCommand,
    proguard: proguardRoute,
    "dart-symbol-map": dartSymbolMapRoute,
    "wasm-split": wasmSplitCommand,
  },
  docs: {
    brief: topLevelBrief("debug-files"),
    fullDescription:
      "Create and manage debug information files (DIFs) for source context " +
      "in Sentry stack traces.",
  },
});
