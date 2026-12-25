import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { detectCommand } from "./detect.js";
import { listCommand } from "./list.js";
import { setCommand } from "./set.js";
import { viewCommand } from "./view.js";

export const platformRoute = buildRouteMap({
  routes: {
    detect: detectCommand,
    list: listCommand,
    set: setCommand,
    view: viewCommand,
  },
  docs: {
    brief: topLevelBrief("platform"),
    fullDescription:
      "List and view the valid Sentry platform identifiers — the full set " +
      "behind `sentry project create <name>:<platform>` — and the SDK and " +
      "wizard that set each one up, detect the platforms of a project's " +
      "apps, and set a project's platform.\n\n" +
      "Alias: `sentry platforms` → `sentry platform list`",
    hideRoute: {},
  },
});
