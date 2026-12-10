/** Project client key commands. */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { createCommand } from "./create.js";
import { editCommand } from "./edit.js";
import { listCommand } from "./list.js";

export const dsnRoute = buildRouteMap({
  routes: { list: listCommand, create: createCommand, edit: editCommand },
  docs: {
    brief: topLevelBrief("dsn"),
    fullDescription:
      "List, create, and edit the client keys (DSNs) of Sentry projects.",
    hideRoute: {},
  },
});
