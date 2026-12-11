/**
 * sentry span explore
 *
 * Query aggregate data of the spans dataset; see {@link buildExploreCommand}.
 */

import { buildExploreCommand } from "../explore.js";

export const exploreCommand = buildExploreCommand("spans");
