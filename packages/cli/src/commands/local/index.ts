import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import {
  daemonRoute,
  envelopeRoute,
  eventRoute,
  logRoute,
  sessionRoute,
  traceRoute,
} from "./management.js";
import { processRoute } from "./process.js";
import { runCommand } from "./run.js";
import { serverCommand } from "./server.js";

export const localRoute = buildRouteMap({
  routes: {
    daemon: daemonRoute,
    envelope: envelopeRoute,
    event: eventRoute,
    process: processRoute,
    log: logRoute,
    serve: serverCommand,
    session: sessionRoute,
    trace: traceRoute,
    run: runCommand,
  },
  defaultCommand: "serve",
  docs: {
    brief: topLevelBrief("local"),
    fullDescription:
      "Run a local development server to capture Sentry SDK events\n" +
      "from your dev stack.\n\n" +
      "Commands:\n" +
      "  serve      Start the server and tail events (default)\n" +
      "  run        Run a command with SENTRY_SPOTLIGHT auto-injected\n" +
      "  process    Restart and wait for the processes of a session run\n" +
      "  daemon     Manage the shared telemetry daemon\n" +
      "  session    Create, inspect, configure, reset, and close sessions\n" +
      "  trace      List a session's traces and view one as a span tree\n" +
      "  event      Query decoded session events\n" +
      "  log        List a session's logs\n" +
      "  envelope   Query raw session envelopes",
  },
});
