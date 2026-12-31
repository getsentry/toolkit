/**
 * The address a command listens on for its session, when the session's own one
 * doesn't do: another `--host` or `--port`, or more browser origins.
 */

import { request } from "node:http";
import { pipeline, Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { Hono } from "hono";
import { proxy } from "hono/proxy";
import { logger } from "../../lib/logger.js";
import { createAllowedOrigins, isAllowedOrigin } from "./allowed-origins.js";
import { requestedMethod, UNSCOPED_INGEST_RE } from "./control-plane.js";
import {
  isLoopbackAddressed,
  isLoopbackHost,
  LOOPBACK_ORIGIN_RE,
} from "./loopback.js";
import { SERVER_IDENTIFIER } from "./server.js";
import { getLocalUiConnectionUrl } from "./ui.js";

/** The `@local` Sentry API and its web links. */
const API_PATH_RE = /^\/(?:api\/0|organizations)\//;

/** Names the session on `/health`, so a run doesn't send it everything twice. */
export const SESSION_HEADER = "X-Sentry-Local-Session";

/** Where the session takes a request, or undefined when this doesn't serve it. */
function sessionUrlFor(
  streamUrl: string,
  { url, method, reads }: { url: string; method: string; reads: boolean },
): string | undefined {
  const { pathname, search, searchParams } = new URL(url);
  const own = new URL(streamUrl);
  if (pathname.startsWith(own.pathname)) {
    const rest = pathname.slice(own.pathname.length);
    return method === "POST" &&
      UNSCOPED_INGEST_RE.test(rest.replace(/^\/process\/[^/]+/, ""))
      ? `${streamUrl}${rest}${search}`
      : undefined;
  }
  const ingest = method === "POST" && UNSCOPED_INGEST_RE.exec(pathname);
  if (ingest) return `${streamUrl}${ingest[1] ?? ""}${search}`;
  if (!reads || method !== "GET") return undefined;
  if (pathname === "/stream") {
    // Only the command itself holds the session open.
    searchParams.delete("lease");
    return `${streamUrl}?${searchParams.toString()}`;
  }
  return API_PATH_RE.test(pathname)
    ? new URL(`${pathname}${search}`, streamUrl).href
    : undefined;
}

/**
 * `fetch` with a Host header, which Node's own `fetch` ignores. A client that
 * goes away cancels the body, and that closes the connection.
 */
function fetchAs(host: string, forwarded: Request): Promise<Response> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      forwarded.url,
      {
        // A kept-alive connection can close just as it is reused, which would
        // lose an envelope.
        agent: false,
        headers: { ...Object.fromEntries(forwarded.headers), host },
        method: forwarded.method,
      },
      (answer) => {
        const status = answer.statusCode ?? 502;
        const headers = new Headers();
        for (const [name, value] of Object.entries(answer.headers)) {
          headers.set(name, String(value));
        }
        const hasBody = status !== 204 && status !== 304;
        if (!hasBody) answer.resume();
        resolve(
          new Response(
            hasBody ? (Readable.toWeb(answer) as ReadableStream) : undefined,
            { status, headers },
          ),
        );
      },
    ).on("error", reject);
    if (!forwarded.body) {
      outgoing.end();
      return;
    }
    const body = forwarded.body as NodeReadableStream<Uint8Array<ArrayBuffer>>;
    pipeline(Readable.fromWeb(body), outgoing, (error) => {
      if (error) logger.debug("Could not forward to the session", error);
    });
  });
}

/**
 * Forward what SDKs and OTLP exporters send to the session.
 * With `reads`, also serve its stream and the `@local` API. Everything else,
 * such as the control API and the session list, is not found here.
 *
 * On a host other than loopback, every machine that reaches the address can
 * use it, so only `local serve` sets `reads`.
 */
export function createSessionListener(
  { id, streamUrl }: { readonly id: string; readonly streamUrl: string },
  {
    host,
    reads,
    allowedOrigins,
  }: {
    readonly host: string;
    readonly reads: boolean;
    readonly allowedOrigins?: readonly string[] | undefined;
  },
): Hono {
  const app = new Hono();
  const allowed = createAllowedOrigins(allowedOrigins);
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Powered-By", SERVER_IDENTIFIER);
  });
  app.get("/health", (c) => {
    // Only for commands on this machine: any page that knows the ID may send
    // events, and one can read this under a hostname of its own.
    if (
      isLoopbackHost(host) &&
      isLoopbackAddressed(c.req.url, c.req.header("host"))
    ) {
      c.header(SESSION_HEADER, id);
    }
    return c.text("OK");
  });
  app.all("*", async (c) => {
    const { url } = c.req;
    const method = requestedMethod(c.req);
    // On loopback, only SDKs may use another name for this machine, such as
    // `host.docker.internal`, so no website can read events by DNS rebinding.
    const isLocal = isLoopbackAddressed(url, c.req.header("host"));
    if (method !== "POST" && isLoopbackHost(host) && !isLocal) {
      return c.body(null, 403);
    }
    if (reads && method === "GET" && c.req.path === "/") {
      const viewerUrl = getLocalUiConnectionUrl(url);
      return viewerUrl ? c.redirect(viewerUrl) : await c.notFound();
    }
    const target = sessionUrlFor(streamUrl, { url, method, reads });
    if (!target) return await c.notFound();

    const headers = new Headers(c.req.raw.headers);
    // The session answers only loopback, and it tells an SDK's own deliveries
    // from the app's requests by the address that the SDK used.
    const { host: authority, port } = new URL(url);
    const sessionHost = isLocal ? authority : `localhost:${port || "80"}`;
    // Reads by pages of other origins are up to the session, which knows only
    // loopback ones. So are events for its own URL, which it takes from any.
    const origin = c.req.header("origin");
    const isAllowed = isAllowedOrigin(allowed, origin);
    if (
      method === "POST" &&
      !c.req.path.startsWith(new URL(streamUrl).pathname) &&
      !(isAllowed || !origin || LOOPBACK_ORIGIN_RE.test(origin))
    ) {
      return c.body(null, 403);
    }
    if (isAllowed) headers.set("origin", "http://localhost");
    const response = await proxy(target, {
      raw: c.req.raw,
      headers,
      customFetch: (forwarded) => fetchAs(sessionHost, forwarded),
    });
    if (origin && isAllowed) {
      response.headers.set("Access-Control-Allow-Origin", origin);
      // A listed origin can be a tunnel or LAN host, which Chrome treats as
      // less private than loopback and preflights with this header.
      if (c.req.header("access-control-request-private-network") === "true") {
        response.headers.set("Access-Control-Allow-Private-Network", "true");
      }
    }
    return response;
  });
  return app;
}
