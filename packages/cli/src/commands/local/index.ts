import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { daemonRoute, envelopeRoute, sessionRoute } from "./management.js";
import { runCommand } from "./run.js";
import { serverCommand } from "./server.js";
import { tailCommand } from "./tail.js";

export const localRoute = buildRouteMap({
  routes: {
    daemon: daemonRoute,
    envelope: envelopeRoute,
    serve: serverCommand,
    session: sessionRoute,
    run: runCommand,
    tail: tailCommand,
  },
  defaultCommand: "serve",
  docs: {
    brief: topLevelBrief("local"),
    fullDescription:
      "Run a local development server to capture Sentry SDK events\n" +
      "from your dev stack.\n\n" +
      "Commands:\n" +
      "  run        Run a command with SENTRY_SPOTLIGHT auto-injected\n" +
      "             (default when the project has a dev command)\n" +
      "  serve      Start the server and tail events (default otherwise)\n" +
      "  tail       Show what a session captured, then follow it\n" +
      "  daemon     Manage the shared telemetry daemon\n" +
      "  session    Create, inspect, configure, reset, and close sessions\n" +
      "  envelope   Query raw session envelopes\n\n" +
      "Read a session's issues, traces, and logs with the regular commands on\n" +
      "@local/<session>, as in 'sentry trace list @local/web'.",
  },
});
