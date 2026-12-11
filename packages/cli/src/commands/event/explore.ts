/**
 * sentry event explore
 *
 * Query aggregate data of the errors dataset; see {@link buildExploreCommand}.
 */

import { buildExploreCommand } from "../explore.js";

export const exploreCommand = buildExploreCommand("errors");
