/**
 * sentry timeseries-annotation
 *
 * Read organization timeseries annotations. There is no write command.
 */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { listCommand } from "./list.js";

export const timeseriesAnnotationRoute = buildRouteMap({
  routes: {
    list: listCommand,
  },
  defaultCommand: "list",
  docs: {
    brief: topLevelBrief("timeseries-annotation"),
    fullDescription:
      "An annotation marks a point in time when an external event could change the shape of your data. It can also be a range. It is drawn on a chart and returned by the API so a person or an agent can see what might explain a move in the data.\n\n" +
      "An external event is not a telemetry event. A deploy, a release, a feature flag flip, an inbound filter change, an infrastructure change, an SDK update, or an outage.\n\n" +
      "Alias: `sentry timeseries-annotations` → `sentry timeseries-annotation list`",
    hideRoute: {},
  },
});
