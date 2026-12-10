/**
 * sentry metric explore
 *
 * Query aggregate data of the tracemetrics dataset; see {@link buildExploreCommand}.
 */

import { buildExploreCommand } from "../explore.js";

export const exploreCommand = buildExploreCommand("tracemetrics");
