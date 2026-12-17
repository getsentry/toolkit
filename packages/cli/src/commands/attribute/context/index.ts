/** `sentry attribute context`: describe custom attributes, or delete their context. */

import { buildRouteMap } from "../../../lib/route-map.js";
import { briefCommand } from "./brief.js";
import { deleteCommand } from "./delete.js";
import { detailsCommand } from "./details.js";
import { examplesCommand } from "./examples.js";

export const contextRoute = buildRouteMap({
  routes: {
    brief: briefCommand,
    details: detailsCommand,
    examples: examplesCommand,
    delete: deleteCommand,
  },
  docs: {
    brief: "Describe a custom attribute, or delete its context",
    fullDescription:
      "Context contains additional details about an attribute: " +
      "a short brief, longer details, and example values. " +
      "Each command saves one of them and keeps the others; " +
      "an attribute's context starts with its brief.",
    hideRoute: {},
  },
});
