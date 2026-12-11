/**
 * sentry replay
 *
 * Search, inspect, and download Session Replays.
 */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { downloadCommand } from "./download.js";
import { exploreCommand } from "./explore.js";
import { listCommand } from "./list.js";
import { viewCommand } from "./view.js";

export const replayRoute = buildRouteMap({
  routes: {
    list: listCommand,
    view: viewCommand,
    download: downloadCommand,
    explore: exploreCommand,
  },
  defaultCommand: "view",
  docs: {
    brief: topLevelBrief("replay"),
    fullDescription:
      "Search and inspect Session Replays from your Sentry organization.\n\n" +
      "Commands:\n" +
      "  list     List recent replays in an org or project\n" +
      "  view     View details of a specific replay\n" +
      "  download Download a replay recording as rrweb JSON\n" +
      "  explore  Query replays by their fields\n\n" +
      "Alias: `sentry replays` → `sentry replay list`",
    hideRoute: {},
  },
});
