import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { listCommand } from "./list.js";

export const memberRoute = buildRouteMap({
  routes: {
    list: listCommand,
  },
  docs: {
    brief: topLevelBrief("member"),
    fullDescription:
      "List the members of your Sentry organizations.\n\n" +
      "Alias: `sentry members` → `sentry member list`",
    hideRoute: {},
  },
});
