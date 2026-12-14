/** `sentry attribute context`: save and delete custom attributes' context. */

import { buildRouteMap } from "../../../lib/route-map.js";
import { deleteCommand } from "./delete.js";
import { editCommand } from "./edit.js";

export const contextRoute = buildRouteMap({
  routes: { edit: editCommand, delete: deleteCommand },
  docs: {
    brief: "Save or delete a custom attribute's context",
    fullDescription:
      "Context is what Sentry shows for a custom span, log, or metric " +
      "attribute: a short brief, longer details, and example values.",
    hideRoute: {},
  },
});
