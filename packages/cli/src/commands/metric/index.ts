/**
 * sentry metric
 *
 * Query the metrics an application sends to Sentry.
 */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { exploreCommand } from "./explore.js";

export const metricRoute = buildRouteMap({
  routes: {
    explore: exploreCommand,
  },
  docs: {
    brief: topLevelBrief("metric"),
    fullDescription:
      "Query the metrics an application sends to Sentry.\n\n" +
      "Commands:\n" +
      "  explore  Query aggregate metric data",
  },
});
