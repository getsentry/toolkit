import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { listCommand } from "./list.js";
import { viewCommand } from "./view.js";

export const platformRoute = buildRouteMap({
  routes: {
    list: listCommand,
    view: viewCommand,
  },
  docs: {
    brief: topLevelBrief("platform"),
    fullDescription:
      "List and view the valid Sentry platform identifiers — the full set " +
      "behind `sentry project create <name>:<platform>` — and the SDK and " +
      "wizard that set each one up.\n\n" +
      "Alias: `sentry platforms` → `sentry platform list`",
    hideRoute: {},
  },
});
