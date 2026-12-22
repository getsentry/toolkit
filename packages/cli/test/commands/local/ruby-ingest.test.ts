import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, test } from "vitest";
import { startRubyIngest } from "../../../src/commands/local/ruby-ingest.js";
import { shutdownServer } from "../../../src/commands/local/run.js";
import { originalFetch } from "../../helpers.js";

/** Forward `body` through a Ruby ingest port to a server with `handler`. */
async function postThrough(
  handler: RequestListener,
  { stopFirst = false } = {},
): Promise<{ response: Response; host: string }> {
  const server = createServer(handler);
  await new Promise<void>((done) => {
    server.listen(0, "127.0.0.1", done);
  });
  const { port } = server.address() as AddressInfo;
  try {
    const url = await startRubyIngest(
      `http://127.0.0.1:${port}/stream/app/web`,
    );
    if (stopFirst) {
      await shutdownServer(server);
    }
    // The Ruby SDK keeps only the host and port of the URL.
    const { host } = new URL(url ?? "");
    const response = await originalFetch()(`http://${host}/stream`, {
      method: "POST",
      headers: { "Content-Encoding": "gzip" },
      body: "envelope",
    });
    return { response, host };
  } finally {
    await shutdownServer(server);
  }
}

describe("startRubyIngest", () => {
  test("forwards an envelope to the app's URL and returns the answer", async () => {
    let received: unknown;
    const { response, host } = await postThrough((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += String(chunk)));
      req.on("end", () => {
        const { "content-encoding": encoding, host: via } = req.headers;
        received = { method: req.method, url: req.url, encoding, via, body };
        res.writeHead(413).end("too large");
      });
    });
    expect(received).toEqual({
      method: "POST",
      url: "/stream/app/web",
      encoding: "gzip",
      // The receiver tells the SDK's own deliveries by this port.
      via: host,
      body: "envelope",
    });
    expect(response.status).toBe(413);
    expect(await response.text()).toBe("too large");
  });

  test("answers with an error when the receiver is gone", async () => {
    const { response } = await postThrough(() => {}, { stopFirst: true });
    expect(response.status).toBe(502);
  });
});
