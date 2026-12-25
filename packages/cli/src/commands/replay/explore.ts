/**
 * sentry replay explore
 *
 * Query aggregate data of the replays dataset; see {@link buildExploreCommand}.
 */

import { buildExploreCommand } from "../explore.js";

export const exploreCommand = buildExploreCommand("replays");
