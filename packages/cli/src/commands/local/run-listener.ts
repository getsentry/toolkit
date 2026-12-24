/** Loopback listeners that a `local run` keeps open for its apps. */

import { createServer, type RequestListener } from "node:http";
import { logger } from "../../lib/logger.js";

/**
 * Listen on a free loopback port until the CLI exits, without keeping the CLI
 * running. Returns the port, or undefined when it can't listen.
 */
export function listenDuringRun(
  handler: RequestListener,
): Promise<number | undefined> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.unref();
    server.on("connection", (socket) => socket.unref());
    server.once("error", (error) => {
      logger.debug("Could not listen on a loopback port", error);
      resolve(undefined);
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(
        typeof address === "object" && address ? address.port : undefined,
      );
    });
  });
}
