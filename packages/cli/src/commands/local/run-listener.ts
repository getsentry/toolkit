/** Listeners that a `local run` keeps open for its apps. */

import { createServer, type RequestListener } from "node:http";
import { logger } from "../../lib/logger.js";

/**
 * Listen until the CLI exits, without keeping the CLI running: on a free
 * loopback port, or on `address`, at `port` when that is free. Returns the
 * port, or undefined when it can't listen.
 */
export async function listenDuringRun(
  handler: RequestListener,
  { address = "127.0.0.1", port = 0 } = {},
): Promise<number | undefined> {
  const bound = await new Promise<number | undefined>((resolve) => {
    const server = createServer(handler);
    server.unref();
    server.on("connection", (socket) => socket.unref());
    server.once("error", (error) => {
      logger.debug(`Could not listen on ${address}:${port}`, error);
      resolve(undefined);
    });
    server.listen(port, address, () => {
      const info = server.address();
      resolve(typeof info === "object" && info ? info.port : undefined);
    });
  });
  return bound === undefined && port !== 0
    ? await listenDuringRun(handler, { address })
    : bound;
}
