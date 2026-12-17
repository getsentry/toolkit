/** `sentry attribute context`: edit and delete custom attributes' context. */

import { buildRouteMap } from "../../../lib/route-map.js";
import { deleteCommand } from "./delete.js";
import { editCommand } from "./edit.js";

export const contextRoute = buildRouteMap({
  routes: { edit: editCommand, delete: deleteCommand },
  docs: {
    brief: "Edit or delete a custom attribute's context",
    fullDescription:
      "Context contains additional details about an attribute: " +
      "a short brief, longer details, and example values.",
    hideRoute: {},
  },
});
