/**
 * sentry span
 *
 * List and explore individual spans within distributed traces or across projects.
 */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { exploreCommand } from "./explore.js";
import { listCommand } from "./list.js";
import { viewCommand } from "./view.js";

export const spanRoute = buildRouteMap({
  routes: {
    list: listCommand,
    view: viewCommand,
    explore: exploreCommand,
  },
  defaultCommand: "view",
  docs: {
    brief: topLevelBrief("span"),
    fullDescription:
      "List and explore individual spans within distributed traces or across projects.\n\n" +
      "Commands:\n" +
      "  list     List spans in a project or trace\n" +
      "  view     View details of specific spans\n" +
      "  explore  Query aggregate span data\n\n" +
      "Alias: `sentry spans` → `sentry span list`",
  },
});
