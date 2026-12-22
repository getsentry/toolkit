/**
 * `sentry local serve --otlp`: the receiver's OTLP/HTTP routes on port 4318
 * too, where OpenTelemetry exporters send when nothing sets their endpoint.
 */

import type { Server } from "node:http";
import { Hono } from "hono";
import { PORT_IN_USE_FIELD, ValidationError } from "../../lib/errors.js";
import { probeLocalHealth, tryListen } from "./server.js";
import { formatLocalServerUrl } from "./ui.js";

/** The port OpenTelemetry's exporters default to for OTLP over HTTP. */
export const OTLP_HTTP_PORT = 4318;

/**
 * Serve `/v1/traces` and `/v1/logs` as `receiver` serves them under
 * `/stream`, so its Host and Origin checks and its buffer apply unchanged.
 */
export function buildOtlpPortApp(receiver: Hono): Hono {
  const app = new Hono();
  app.all("/v1/:signal{(?:traces|logs)/?}", (c) => {
    const url = new URL(c.req.url);
    url.pathname = `/stream${url.pathname}`;
    return receiver.fetch(new Request(url, c.req.raw));
  });
  return app;
}

/**
 * Listen for OTLP on `host`, at `port`, until `server` closes, and return the
 * URL. Never falls back to another port: an exporter with the default
 * endpoint would not find it.
 */
export async function listenOtlpPort(
  receiver: Hono,
  server: Server,
  host: string,
  port = OTLP_HTTP_PORT,
): Promise<string> {
  const url = formatLocalServerUrl(host, port);
  const inUse = new ValidationError(
    `Port ${port} is already in use, so --otlp can't listen on it. Stop what holds it, such as an OpenTelemetry Collector, or leave out --otlp and set OTEL_EXPORTER_OTLP_ENDPOINT in your app to this server's /stream URL.`,
    PORT_IN_USE_FIELD,
  );
  // A bind can succeed next to a listener on another address of this host.
  if ((await probeLocalHealth(url, 2000)) !== "none") {
    throw inUse;
  }
  try {
    const app = buildOtlpPortApp(receiver);
    const { server: otlp } = await tryListen(app, port, host, { retries: 0 });
    server.once("close", () => {
      otlp.close();
      otlp.closeAllConnections();
    });
    return url;
  } catch (error) {
    throw error instanceof ValidationError ? inUse : error;
  }
}
