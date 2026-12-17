import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { addCommand } from "./add.js";
import { deleteCommand } from "./delete.js";
import { listCommand } from "./list.js";

export const integrationRoute = buildRouteMap({
  routes: {
    add: addCommand,
    list: listCommand,
    delete: deleteCommand,
  },
  docs: {
    brief: topLevelBrief("integration"),
    fullDescription:
      "List and remove integrations (GitHub, GitLab, Slack, Jira, ...) installed on your Sentry organizations, and connect GitHub.\n\n" +
      "Alias: `sentry integrations` → `sentry integration list`",
    hideRoute: {},
  },
});
