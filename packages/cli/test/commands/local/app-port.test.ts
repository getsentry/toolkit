import { createServer, request, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, test, vi } from "vitest";
import { startAppPort } from "../../../src/commands/local/app-port.js";
import { shutdownServer } from "../../../src/commands/local/server.js";
import { originalFetch } from "../../helpers.js";

const ENVELOPE = [
  { sdk: { name: "sentry.ruby" } },
  { type: "event" },
  { message: "hello" },
]
  .map((part) => JSON.stringify(part))
  .join("\n");

/** Start an app port in front of a server with `handler`, and use it. */
async function withAppPort(
  handler: RequestListener,
  use: (options: {
    origin: string;
    onEnvelope: ReturnType<typeof vi.fn>;
    stop: () => Promise<void>;
  }) => Promise<void>,
  options?: Parameters<typeof startAppPort>[2],
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((done) => {
    server.listen(0, "127.0.0.1", done);
  });
  const { port } = server.address() as AddressInfo;
  const onEnvelope = vi.fn();
  const stop = () => shutdownServer(server);
  try {
    const appPort = await startAppPort(
      `http://127.0.0.1:${port}/ingest/process/web`,
      onEnvelope,
      options,
    );
    await use({ origin: `http://127.0.0.1:${appPort}`, onEnvelope, stop });
  } finally {
    await stop();
  }
}

const post = (url: string, body = ENVELOPE) =>
  originalFetch()(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body,
  });

describe("startAppPort", () => {
  test("forwards every path an SDK posts to, and shows what arrived", async () => {
    const received: unknown[] = [];
    await withAppPort(
      (req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += String(chunk)));
        req.on("end", () => {
          received.push({ url: req.url, host: req.headers.host, body });
          res.end("{}");
        });
      },
      async ({ origin, onEnvelope }) => {
        // As is, with PHP's extra `/stream`, and from a DSN.
        const paths = ["/stream", "/stream/stream", "/stream/api/0/envelope/"];
        const bodies = paths.map((path) => ENVELOPE.replace("hello", path));
        for (const [index, path] of paths.entries()) {
          // oxlint-disable-next-line no-await-in-loop -- posts in order
          const response = await post(origin + path, bodies[index]);
          expect(response.status).toBe(200);
        }
        expect(received).toEqual(
          bodies.map((body) => ({
            url: "/ingest/process/web",
            // The receiver tells the SDK's own deliveries by this port.
            host: new URL(origin).host,
            body,
          })),
        );
        await vi.waitFor(() => expect(onEnvelope).toHaveBeenCalledTimes(3));
        expect(onEnvelope.mock.calls[0]?.[0][0]).toMatchObject({
          sdk: { name: "sentry.ruby" },
        });
      },
    );
  });

  test("forwards once what an SDK sends to both the URL and the DSN", async () => {
    const received: string[] = [];
    await withAppPort(
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const body = Buffer.concat(chunks);
          received.push(
            (req.headers["content-encoding"] === "gzip"
              ? gunzipSync(body)
              : body
            ).toString(),
          );
          res.end("{}");
        });
      },
      async ({ origin }) => {
        const log = (header: object, ...more: string[]) =>
          [
            JSON.stringify(header),
            '{"type":"log"}',
            '{"items":[{"body":"same"}]}',
            ...more,
          ].join("\n");
        const url = `${origin}/stream`;
        const dsn = `${origin}/stream/api/0/envelope/`;
        const viaUrl = log({});
        // The copy for the DSN names it, is compressed, and has a report.
        const viaDsn = log({ dsn }, '{"type":"client_report"}', "{}");
        const copy = await originalFetch()(dsn, {
          method: "POST",
          headers: { "Content-Encoding": "gzip" },
          body: gzipSync(viaDsn),
        });
        expect(copy.status).toBe(200);
        expect((await post(url, viaUrl)).status).toBe(200);
        expect(received).toEqual([viaDsn]);

        // Equal items sent the same way are two sends, each with a copy.
        await post(url, viaUrl);
        await post(url, viaUrl);
        await post(dsn, viaDsn);
        await post(dsn, viaDsn);
        expect(received).toEqual([viaDsn, viaUrl, viaUrl]);
      },
    );
  });

  test("sends a copy to another receiver, and works without it", async () => {
    const copies: { url: string | undefined; body: string }[] = [];
    const answer: RequestListener = (req, res) => {
      req.resume();
      res.end("{}");
    };
    const other = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += String(chunk)));
      req.on("end", () => {
        copies.push({ url: req.url, body });
        res.writeHead(500).end();
      });
    });
    await new Promise<void>((done) => {
      other.listen(0, "127.0.0.1", done);
    });
    const { port } = other.address() as AddressInfo;
    await withAppPort(
      answer,
      async ({ origin }) => {
        await post(`${origin}/stream/api/0/envelope/`);
        await vi.waitFor(() => expect(copies).toHaveLength(1));
        await post(`${origin}/stream/v1/traces`);
        await vi.waitFor(() => expect(copies).toHaveLength(2));
        await originalFetch()(`${origin}/capabilities`);
        expect(copies).toEqual([
          { url: "/stream", body: ENVELOPE },
          { url: "/stream/v1/traces", body: ENVELOPE },
        ]);
        await shutdownServer(other);
        expect((await post(`${origin}/stream`)).status).toBe(200);
      },
      { copyTo: `http://127.0.0.1:${port}/stream` },
    );
  });

  test("keeps the OTLP signal and paths that take no telemetry", async () => {
    const urls: (string | undefined)[] = [];
    await withAppPort(
      (req, res) => {
        urls.push(req.url);
        req.resume();
        res.end();
      },
      async ({ origin }) => {
        await post(`${origin}/stream/v1/traces`);
        await originalFetch()(`${origin}/capabilities?a=1`);
        expect(urls).toEqual([
          "/ingest/process/web/v1/traces",
          "/capabilities?a=1",
        ]);
      },
    );
  });

  test("takes only deliveries from a container, and names loopback", async () => {
    const received: string[] = [];
    await withAppPort(
      (req, res) => {
        received.push(`${req.method} ${req.url} ${req.headers.host}`);
        req.resume();
        res.end("{}");
      },
      async ({ origin }) => {
        const send = async (method: string, path: string) =>
          (await originalFetch()(origin + path, { method })).status;
        const refused = await Promise.all([
          send("GET", "/"),
          send("GET", "/stream"),
          send("GET", "/api/0/organizations/"),
          send("DELETE", "/stream"),
          send("POST", "/_local/daemon/stop"),
          send("POST", "/retention"),
        ]);
        expect(refused).toEqual(refused.map(() => 404));
        expect(received).toEqual([]);

        await post(`${origin}/stream`);
        await send("POST", "/stream/v1/logs");
        await send("OPTIONS", "/stream");
        expect(received).toEqual([
          expect.stringMatching(/^POST \/ingest\/process\/web 127\.0\.0\.1:/),
          expect.stringMatching(/^POST \/ingest\/process\/web\/v1\/logs 127/),
          expect.stringMatching(/^OPTIONS \/ingest\/process\/web 127/),
        ]);
        expect(received[0]).not.toContain(new URL(origin).host);
      },
      {
        container: {
          address: "127.0.0.1",
          port: 0,
          host: "host.docker.internal",
        },
      },
    );
  });

  test("uses the port it is given, or a free one when that is taken", async () => {
    const taken = createServer();
    await new Promise<void>((done) => {
      taken.listen(0, "127.0.0.1", done);
    });
    const { port } = taken.address() as AddressInfo;
    const start = () =>
      startAppPort("http://127.0.0.1:1/stream", vi.fn(), {
        container: {
          address: "127.0.0.1",
          host: "host.docker.internal",
          port,
        },
      });
    const other = await start();
    expect(other).toBeGreaterThan(0);
    expect(other).not.toBe(port);
    await shutdownServer(taken);
    expect(await start()).toBe(port);
  });

  test("forwards to the receiver whatever host the request names", async () => {
    const urls: (string | undefined)[] = [];
    const elsewhere = vi.fn<RequestListener>((_req, res) => {
      res.end();
    });
    await withAppPort(elsewhere, async ({ origin: other }) => {
      await withAppPort(
        (req, res) => {
          urls.push(req.url);
          req.resume();
          res.end();
        },
        async ({ origin }) => {
          const { host } = new URL(other);
          // fetch would normalize these. The last one is no valid URL.
          for (const path of [`//${host}/x`, `${other}/x`, "//"]) {
            // oxlint-disable-next-line no-await-in-loop -- sends in order
            await new Promise<void>((done, fail) => {
              request(origin, { path }, (res) => {
                res.resume();
                res.on("end", done);
              })
                .on("error", fail)
                .end();
            });
          }
          expect(urls).toEqual([`//${host}/x`, `${other}/x`, "//"]);
          expect(elsewhere).not.toHaveBeenCalled();
        },
      );
    });
  });

  test("passes a refusal on, and doesn't count it as sent", async () => {
    await withAppPort(
      (req, res) => {
        req.resume();
        req.on("end", () => res.writeHead(413).end("too large"));
      },
      async ({ origin, onEnvelope }) => {
        const response = await post(`${origin}/stream`);
        expect(response.status).toBe(413);
        expect(await response.text()).toBe("too large");
        expect(onEnvelope).not.toHaveBeenCalled();
      },
    );
  });

  test("answers with an error when the receiver is gone", async () => {
    await withAppPort(
      () => {},
      async ({ origin, stop }) => {
        await stop();
        expect((await post(`${origin}/stream`)).status).toBe(502);
      },
    );
  });
});
