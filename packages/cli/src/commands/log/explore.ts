/**
 * sentry log explore
 *
 * Query aggregate data of the logs dataset; see {@link buildExploreCommand}.
 */

import { buildExploreCommand } from "../explore.js";

export const exploreCommand = buildExploreCommand("logs");
