/**
 * A DSN for apps that have none, so their SDK behaves as if one were set.
 *
 * Without a DSN, some Node.js SDK versions add no trace headers to outgoing
 * requests even when Spotlight is on, so an app and the services it calls end
 * up in separate traces.
 */

import { createServer } from "node:http";
import { logger } from "../../lib/logger.js";

/**
 * Another spelling of 127.0.0.1. The Python SDK takes every request to its
 * DSN's hostname for one to Sentry and leaves it out of the trace, so
 * `localhost` or `127.0.0.1` would hide calls to the user's own services.
 */
const PLACEHOLDER_HOST = "127.1";

/**
 * Start a loopback endpoint that accepts envelopes and drops them, since
 * Spotlight already delivers them, and return a DSN for it. It has to answer:
 * when the connection is refused, `@sentry/node` 8 and 9 report the lost
 * envelope in another envelope, endlessly.
 *
 * It runs until the CLI exits and doesn't keep the CLI running. Returns
 * undefined when it can't listen; the run works without it.
 */
export function startPlaceholderDsn(): Promise<string | undefined> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
      });
      req.resume();
    });
    server.unref();
    server.on("connection", (socket) => socket.unref());
    server.once("error", (error) => {
      logger.debug("Could not start the placeholder DSN endpoint", error);
      resolve(undefined);
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve(`http://local@${PLACEHOLDER_HOST}:${port}/0`);
    });
  });
}
