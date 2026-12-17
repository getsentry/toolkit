import { buildRouteMap } from "../../../lib/route-map.js";
import { startCommand } from "./start.js";
import { verifyCommand } from "./verify.js";

export const signupRoute = buildRouteMap({
  routes: { start: startCommand, verify: verifyCommand },
  defaultCommand: "start",
  docs: {
    brief: "Create a Sentry account and log in to it",
    fullDescription:
      "Create a Sentry account on sentry.io and log the CLI in to it.\n\n" +
      "Commands:\n  start   Start a signup (default)\n  verify  Finish a signup with the emailed code",
    hideRoute: { start: true },
  },
});
