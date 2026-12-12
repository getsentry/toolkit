import { buildRouteMap } from "../../../lib/route-map.js";
import { addCommand } from "./add.js";
import { removeCommand } from "./remove.js";

export const projectTeamRoute = buildRouteMap({
  routes: {
    add: addCommand,
    remove: removeCommand,
  },
  // `remove`, not `delete`: the team stays, only its access goes.
  aliases: { rm: "remove" },
  docs: {
    brief: "Manage which teams have access to a project",
    fullDescription:
      "Give teams access to a project, or remove it.\n\n" +
      "To list a project's teams, use `sentry team list <org>/<project>`.",
    hideRoute: {},
  },
});
