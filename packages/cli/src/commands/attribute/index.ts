/** Trace item attribute commands. */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { contextRoute } from "./context/index.js";
import { listCommand } from "./list.js";
import { viewCommand } from "./view.js";

export const attributeRoute = buildRouteMap({
  routes: { list: listCommand, view: viewCommand, context: contextRoute },
  docs: {
    brief: topLevelBrief("attribute"),
    fullDescription:
      "List and view the attributes available on spans, logs, and trace metrics, " +
      "and manage the context of custom ones.\n\n" +
      "Alias: `sentry attributes` → `sentry attribute list`",
    hideRoute: {},
  },
});
