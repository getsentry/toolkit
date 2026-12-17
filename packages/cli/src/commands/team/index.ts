import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { createCommand } from "./create.js";
import { linkCommand } from "./link.js";
import { listCommand } from "./list.js";
import { unlinkCommand } from "./unlink.js";

export const teamRoute = buildRouteMap({
  routes: {
    create: createCommand,
    link: linkCommand,
    list: listCommand,
    unlink: unlinkCommand,
  },
  docs: {
    brief: topLevelBrief("team"),
    fullDescription:
      "List and manage teams in your Sentry organizations, and link them to " +
      "the projects they can access.\n\n" +
      "Alias: `sentry teams` → `sentry team list`",
    hideRoute: {},
  },
});
