/** `sentry local serve --otlp`: OTLP/HTTP on port 4318 into the same server. */

import type { Server } from "node:http";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  buildOtlpPortApp,
  listenOtlpPort,
} from "../../../src/commands/local/otlp-port.js";
import { createLocalRetentionBuffer } from "../../../src/commands/local/retention-buffer.js";
import {
  buildApp,
  serverCommand,
  tryListen,
} from "../../../src/commands/local/server.js";
import type { SentryContext } from "../../../src/context.js";
import { originalFetch } from "../../helpers.js";

const span = (spanId: string, attributes: Record<string, string> = {}) => ({
  traceId: "89143b0763095bd9c9955e8175d1fb24",
  spanId,
  name: "job",
  kind: 3,
  startTimeUnixNano: "1700000000000000000",
  endTimeUnixNano: "1700000001000000000",
  attributes: Object.entries(attributes).map(([key, stringValue]) => ({
    key,
    value: { stringValue },
  })),
});
const TRACES = {
  resourceSpans: [{ scopeSpans: [{ spans: [span("0000000000000001")] }] }],
};
const LOGS = {
  resourceLogs: [
    { scopeLogs: [{ logRecords: [{ body: { stringValue: "hello" } }] }] },
  ],
};

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});

const mockedFetch = globalThis.fetch;
const servers: Server[] = [];
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
// Probes and exports here only reach this process's own loopback servers.
beforeEach(() => {
  globalThis.fetch = originalFetch();
});
afterEach(async () => {
  globalThis.fetch = mockedFetch;
  await Promise.all(servers.splice(0).map(close));
});

async function listen(app: Hono): Promise<{ server: Server; port: number }> {
  const listening = await tryListen(app, 0, "127.0.0.1");
  servers.push(listening.server);
  return listening;
}

/** A port that was free a moment ago. */
async function freePort(): Promise<number> {
  const { server, port } = await tryListen(new Hono(), 0, "127.0.0.1");
  await close(server);
  return port;
}

describe("the OTLP port", () => {
  const setup = () => {
    const { buffer } = createLocalRetentionBuffer(10);
    const app = buildOtlpPortApp(buildApp(buffer, { uiActions: true }));
    return {
      request: (path: string, init?: RequestInit, host = "localhost") =>
        app.request(`http://${host}:4318${path}`, init),
      types: () =>
        buffer
          .read({ all: true })
          .map((container) => container.getEventTypes()),
      buffer,
    };
  };

  test("feeds traces and logs into the server's buffer", async () => {
    const { request, types } = setup();
    expect((await request("/v1/traces", post(TRACES))).status).toBe(200);
    expect((await request("/v1/logs/", post(LOGS))).status).toBe(200);
    expect(types()).toEqual(expect.arrayContaining([["span"], ["log"]]));
  });

  test("serves nothing else of the server", async () => {
    const { request } = setup();
    for (const path of ["/", "/health", "/stream", "/v1/metrics", "/clear"])
      // oxlint-disable-next-line no-await-in-loop -- one buffer, in order
      expect((await request(path, post({}))).status).toBe(404);
    expect((await request("/v1/traces")).status).toBe(404);
  });

  test("applies the server's Origin and Host rules", async () => {
    const { request, types } = setup();
    const from = (origin: string) => post(TRACES, { Origin: origin });
    const hosted = await request(
      "/v1/traces",
      from("https://local.sentry.dev"),
    );
    expect(hosted.status).toBe(403);
    expect(types()).toEqual([]);
    const page = await request("/v1/traces", from("http://localhost:3000"));
    expect(page.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:3000",
    );
    const container = await request(
      "/v1/traces",
      post(TRACES),
      "host.docker.internal",
    );
    expect(container.status).toBe(200);
  });

  test("drops spans of the exporter's own requests to it", async () => {
    const { request, types } = setup();
    const own = span("0000000000000002", {
      "http.request.method": "POST",
      "url.full": "http://localhost:4318/v1/traces",
    });
    const body = { resourceSpans: [{ scopeSpans: [{ spans: [own] }] }] };
    expect((await request("/v1/traces", post(body))).status).toBe(200);
    expect(types()).toEqual([]);
  });
});

describe("listenOtlpPort", () => {
  test("listens until the server closes", async () => {
    const { buffer } = createLocalRetentionBuffer(10);
    const app = buildApp(buffer);
    const { server } = await listen(app);
    const port = await freePort();
    const url = await listenOtlpPort(app, server, "127.0.0.1", port);
    expect(url).toBe(`http://127.0.0.1:${port}`);
    const response = await fetch(`${url}/v1/traces`, post(TRACES));
    expect(response.status).toBe(200);
    expect(buffer.read({ all: true })).toHaveLength(1);

    await close(server);
    await expect(fetch(`${url}/v1/traces`, post(TRACES))).rejects.toThrow();
  });

  test("fails when another process holds the port", async () => {
    const app = buildApp(createLocalRetentionBuffer(10).buffer);
    const { server } = await listen(app);
    const { port } = await listen(new Hono());
    await expect(
      listenOtlpPort(app, server, "127.0.0.1", port),
    ).rejects.toThrow(`Port ${port} is already in use, so --otlp can't listen`);
  });
});

describe("serve --otlp", () => {
  const serve = async (flags: Record<string, unknown>) => {
    const func = (await serverCommand.loader()) as unknown as (
      this: SentryContext,
      flags: Record<string, unknown>,
    ) => Promise<void>;
    await func.call({ cwd: "/work" } as SentryContext, {
      host: "127.0.0.1",
      quiet: true,
      filter: [],
      format: "human",
      attributes: false,
      open: false,
      otlp: true,
      ...flags,
    });
  };

  test("refuses --session", async () => {
    await expect(serve({ session: "web" })).rejects.toThrow(
      "--otlp cannot be used with --session",
    );
  });

  test("refuses to attach to a server that is already running", async () => {
    const { port } = await listen(
      buildApp(createLocalRetentionBuffer(10).buffer),
    );
    await expect(serve({ port })).rejects.toThrow(
      `A server is already running at http://127.0.0.1:${port}`,
    );
  });
});
