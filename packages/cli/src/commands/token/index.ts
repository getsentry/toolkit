import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { createCommand } from "./create.js";
import { deleteCommand } from "./delete.js";
import { listCommand } from "./list.js";

export const tokenRoute = buildRouteMap({
  routes: {
    list: listCommand,
    create: createCommand,
    delete: deleteCommand,
  },
  docs: {
    brief: topLevelBrief("token"),
    fullDescription:
      "Create, list, and revoke org auth tokens: the org:ci tokens used to upload " +
      "source maps, debug files, and releases from CI.\n\n" +
      "Needs a CLI login from `sentry auth login`. If your login predates org " +
      "auth token support, the first token command asks you to re-authorize.\n\n" +
      "Alias: `sentry tokens` → `sentry token list`",
  },
});
