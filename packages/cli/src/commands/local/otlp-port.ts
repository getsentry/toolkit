/**
 * `sentry local serve` serves the receiver's OTLP/HTTP routes on port 4318
 * too, where OpenTelemetry exporters send when nothing sets their endpoint.
 */

import { Hono } from "hono";
import { logger } from "../../lib/logger.js";
import { probeLocalHealth, tryListen } from "./server.js";
import { isLoopbackAddressed } from "./loopback.js";
import { formatLocalServerUrl } from "./ui.js";

/** What answers OTLP requests: a receiver's app, or a session's forwarder. */
type OtlpReceiver = {
  fetch: (request: Request) => Response | Promise<Response>;
};

/** Send what arrives for a receiver's `/stream` to a session's ingest URL. */
export function sessionOtlpReceiver(ingestUrl: string): OtlpReceiver {
  return {
    fetch: async (request) => {
      if (
        !isLoopbackAddressed(
          request.url,
          request.headers.get("host") ?? undefined,
        )
      ) {
        return new Response(null, { status: 403 });
      }
      const path = new URL(request.url).pathname.slice("/stream".length);
      return await fetch(new Request(`${ingestUrl}${path}`, request));
    },
  };
}

/** The port OpenTelemetry's exporters default to for OTLP over HTTP. */
export const OTLP_HTTP_PORT = 4318;

/**
 * Serve `/v1/traces` and `/v1/logs` as `receiver` serves them under
 * `/stream`, so its Host and Origin checks and its buffer apply unchanged.
 */
export function buildOtlpPortApp(receiver: OtlpReceiver): Hono {
  const app = new Hono();
  app.all("/v1/:signal{(?:traces|logs)/?}", (c) => {
    const url = new URL(c.req.url);
    url.pathname = `/stream${url.pathname}`;
    return receiver.fetch(new Request(url, c.req.raw));
  });
  return app;
}

/**
 * Listen for OTLP on `host`, at `port`, until `signal` aborts, and return the
 * URL, or undefined when the port isn't free. A real collector keeps the
 * port, and no other port is tried: an exporter with the default endpoint
 * would not find it.
 */
export async function listenOtlpPort(
  receiver: OtlpReceiver,
  signal: AbortSignal,
  host: string,
  port = OTLP_HTTP_PORT,
): Promise<string | undefined> {
  const url = formatLocalServerUrl(host, port);
  // A bind can succeed next to a listener on another address of this host.
  if ((await probeLocalHealth(url, 2000)) !== "none") return undefined;
  try {
    const app = buildOtlpPortApp(receiver);
    const { server: otlp } = await tryListen(app, port, host, { retries: 0 });
    signal.addEventListener("abort", () => {
      otlp.close();
      otlp.closeAllConnections();
    });
    return url;
  } catch (error) {
    logger.debug(`Could not listen on ${url}`, error);
    return undefined;
  }
}
