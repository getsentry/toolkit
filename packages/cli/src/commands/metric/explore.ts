/**
 * sentry metric explore
 *
 * Query aggregate data of the tracemetrics dataset; see {@link buildMetricExploreCommand}.
 */

import { buildMetricExploreCommand } from "../explore.js";

export const exploreCommand = buildMetricExploreCommand();
