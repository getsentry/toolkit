import { createServer, request, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, test, vi } from "vitest";
import { startAppPort } from "../../../src/commands/local/app-port.js";
import { shutdownServer } from "../../../src/commands/local/run.js";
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
        for (const path of ["/stream", "/stream/stream", "/api/0/envelope/"]) {
          // oxlint-disable-next-line no-await-in-loop -- posts in order
          expect((await post(origin + path)).status).toBe(200);
        }
        expect(received).toEqual(
          Array.from({ length: 3 }, () => ({
            url: "/ingest/process/web",
            // The receiver tells the SDK's own deliveries by this port.
            host: new URL(origin).host,
            body: ENVELOPE,
          })),
        );
        await vi.waitFor(() => expect(onEnvelope).toHaveBeenCalledTimes(3));
        expect(onEnvelope.mock.calls[0]?.[0][0]).toMatchObject({
          sdk: { name: "sentry.ruby" },
        });
      },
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
