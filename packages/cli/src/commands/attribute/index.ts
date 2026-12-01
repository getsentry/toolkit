/** Trace item attribute commands. */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { listCommand } from "./list.js";
import { viewCommand } from "./view.js";

export const attributeRoute = buildRouteMap({
  routes: { list: listCommand, view: viewCommand },
  docs: {
    brief: topLevelBrief("attribute"),
    fullDescription:
      "List and view the attributes available on spans, logs, and trace metrics.\n\n" +
      "Commands:\n" +
      "  list     List attribute keys with their type and source\n" +
      "  view     View an attribute's details\n\n" +
      "Alias: `sentry attributes` → `sentry attribute list`",
    hideRoute: {},
  },
});
