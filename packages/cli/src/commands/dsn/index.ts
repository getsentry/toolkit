/** Project client key commands. */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { createCommand } from "./create.js";
import { listCommand } from "./list.js";
import { loaderCommand } from "./loader.js";
import { rateLimitCommand } from "./rate-limit.js";
import { renameCommand } from "./rename.js";
import { disableCommand, enableCommand } from "./status.js";

export const dsnRoute = buildRouteMap({
  routes: {
    list: listCommand,
    create: createCommand,
    rename: renameCommand,
    enable: enableCommand,
    disable: disableCommand,
    "rate-limit": rateLimitCommand,
    loader: loaderCommand,
  },
  docs: {
    brief: topLevelBrief("dsn"),
    fullDescription:
      "List and create the client keys (DSNs) of Sentry projects, and change their name, status, rate limit, and Loader Script settings.",
    hideRoute: {},
  },
});
