/**
 * sentry debug-files wasm
 *
 * Route map for WebAssembly debug file commands.
 */

import { buildRouteMap } from "../../../lib/route-map.js";
import { wasmSplitCommand } from "./split.js";

export const wasmRoute = buildRouteMap({
  routes: {
    split: wasmSplitCommand,
  },
  docs: {
    brief: "Work with WebAssembly debug files",
    fullDescription:
      "Prepare WebAssembly modules for symbolication: add build ids and " +
      "split debug data into companion files.",
  },
});
