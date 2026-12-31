/**
 * A receiver without sessions, as Spotlight and older CLI versions run it. The
 * viewer still connects to those.
 */

import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { json, buffer as readBody } from "node:stream/consumers";
import { ingestReceiverEnvelope } from "../../../../packages/cli/src/commands/local/receiver-ingest.ts";
import { createLocalRetentionBuffer } from "../../../../packages/cli/src/commands/local/retention-buffer.ts";
import { LOCAL_RETENTION_EVENT } from "../../../../packages/cli/src/commands/local/retention-limits.ts";
import {
  buildSSEHandler,
  shutdownServer,
} from "../../../../packages/cli/src/commands/local/server.ts";

export async function startPlainReceiver(maxEnvelopes = 10) {
  const retention = createLocalRetentionBuffer(maxEnvelopes);
  const { buffer } = retention;
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const { pathname, searchParams } = new URL(
      request.url ?? "/",
      "http://localhost",
    );
    response.setHeader(
      "Access-Control-Allow-Origin",
      request.headers.origin ?? "*",
    );
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE");
    response.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Last-Event-ID",
    );
    const sendJson = (value: unknown) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    };
    const route = `${request.method} ${pathname}`;
    if (route === "POST /stream") {
      await ingestReceiverEnvelope(buffer, {
        body: await readBody(request),
        contentType: request.headers["content-type"] ?? "",
        encoding: request.headers["content-encoding"],
        receiverUrl: `http://${request.headers.host}/stream`,
        userAgent: request.headers["user-agent"],
      });
      response.end();
    } else if (route === "GET /stream") {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.flushHeaders();
      const writeSSE = async (message: {
        id?: string;
        event?: string;
        data: string;
      }) => {
        const id = message.id ? `id: ${message.id}\n` : "";
        const data = message.data.replaceAll("\n", "\ndata: ");
        response.write(`${id}event: ${message.event}\ndata: ${data}\n\n`);
      };
      const sendSettings = (settings: unknown) =>
        void writeSSE({
          event: LOCAL_RETENTION_EVENT,
          data: JSON.stringify(settings),
        });
      let stopSettings = () => {};
      if (searchParams.get("retention") === "1") {
        stopSettings = retention.subscribeSettings(sendSettings);
        sendSettings(retention.getSettings());
      }
      const lastEventId = request.headers["last-event-id"];
      const reader = buffer.subscribe(
        buildSSEHandler({ writeSSE }, searchParams.has("base64")),
        typeof lastEventId === "string" ? lastEventId : undefined,
      );
      response.on("close", () => {
        buffer.unsubscribe(reader);
        stopSettings();
      });
    } else if (route === "GET /capabilities") {
      sendJson({
        actions: { clear: true, envelope: true },
        retention: "session",
        ...retention.getSettings(),
      });
    } else if (route === "POST /retention") {
      const input = (await json(request)) as { maxEnvelopes: number };
      await retention.resize(input.maxEnvelopes);
      sendJson(retention.getSettings());
    } else if (route === "DELETE /clear") {
      buffer.clear();
      response.writeHead(204).end();
    } else if (route.startsWith("GET /envelope/")) {
      const envelopeId = pathname.slice("/envelope/".length);
      const [found] = buffer.read({ envelopeId });
      response.writeHead(found ? 200 : 404).end(found?.getData());
    } else {
      response.writeHead(request.method === "OPTIONS" ? 204 : 404).end();
    }
  };
  const server = createServer((request, response) => {
    void answer(request, response);
  });
  await new Promise<void>((done) => {
    server.listen(0, "127.0.0.1", done);
  });
  return {
    port: (server.address() as AddressInfo).port,
    retention,
    server,
    stop: () => shutdownServer(server),
  };
}
