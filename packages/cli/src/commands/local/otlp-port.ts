/**
 * `sentry local serve` also listens on port 4318, where OpenTelemetry
 * exporters send when nothing sets their endpoint.
 */

import type { Hono } from "hono";
import { logger } from "../../lib/logger.js";
import { probeLocalHealth, shutdownServer, tryListen } from "./server.js";
import { formatLocalServerUrl } from "./ui.js";

/** The port OpenTelemetry's exporters default to for OTLP over HTTP. */
export const OTLP_HTTP_PORT = 4318;

/**
 * Serve `app` on `host`, at `port`, until `signal` aborts, and return the
 * URL, or undefined when the port isn't free. A real collector keeps the
 * port, and no other port is tried: an exporter with the default endpoint
 * would not find it.
 */
export async function listenOtlpPort(
  app: Hono,
  signal: AbortSignal,
  host: string,
  port = OTLP_HTTP_PORT,
): Promise<string | undefined> {
  const url = formatLocalServerUrl(host, port);
  // A bind can succeed next to a listener on another address of this host.
  if ((await probeLocalHealth(url, 2000)) !== "none") return undefined;
  try {
    const { server } = await tryListen(app, port, host, { retries: 0 });
    signal.addEventListener("abort", () => void shutdownServer(server));
    return url;
  } catch (error) {
    logger.debug(`Could not listen on ${url}`, error);
    return undefined;
  }
}
