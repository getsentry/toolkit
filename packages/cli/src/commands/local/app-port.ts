/**
 * A loopback port for one app of a `local run`, which forwards what the app
 * sends to its receiver or session.
 *
 * SDK envelopes don't say which process sent them, so the port is what tells
 * the run's apps apart. It works with a receiver or daemon of any version, and
 * with SDKs that keep only the host and port of SENTRY_SPOTLIGHT, as
 * sentry-ruby does up to at least 7.3.0.
 */

import { request } from "node:http";
import { pipeline } from "node:stream";
import { urlToHttpOptions } from "node:url";
import { logger } from "../../lib/logger.js";
import { ingestReceiverEnvelope } from "./receiver-ingest.js";
import { createLocalRetentionBuffer } from "./retention-buffer.js";
import { listenDuringRun } from "./run-listener.js";
import { MAX_BODY_BYTES } from "./server.js";
import type { TraceLinkEnvelope } from "./trace-links.js";

/** Where SDKs post: the URL they got, or `/api/<project>/envelope/` of a DSN. */
const INGEST_PATH_RE = /^\/(?:stream|api)(?:\/|$)/;

/** What OTLP exporters append to the URL they got. */
const OTLP_PATH_RE = /\/v1\/(traces|logs)\/?$/;

/** Read what an app sent, as a receiver does, and pass each envelope on. */
function envelopeReader(
  onEnvelope: (envelope: TraceLinkEnvelope) => void,
): (delivery: {
  body: Buffer;
  contentType: string | undefined;
  encoding: string | undefined;
  receiverUrl: string;
}) => Promise<void> {
  const { buffer } = createLocalRetentionBuffer(1);
  buffer.subscribe((container) => {
    const parsed = container.getParsedEnvelope();
    if (parsed) onEnvelope(parsed.envelope);
  });
  return async ({ contentType, ...delivery }) => {
    const signal = OTLP_PATH_RE.exec(
      new URL(delivery.receiverUrl).pathname,
    )?.[1];
    if (signal === "traces" || signal === "logs") {
      const { ingestOtlp } = await import("./otlp.js");
      await ingestOtlp(buffer, signal, {
        ...delivery,
        contentType,
        userAgent: undefined,
      });
    } else {
      await ingestReceiverEnvelope(buffer, {
        ...delivery,
        ...(contentType && { contentType }),
      });
    }
  };
}

/**
 * Forward everything sent to a new loopback port to `ingestUrl`, and call
 * `onEnvelope` with each envelope that arrived there. The Host header stays
 * the one the app used: the receiver recognizes spans of the app's own
 * deliveries by it.
 *
 * Returns the port, or undefined when it can't listen.
 */
export function startAppPort(
  ingestUrl: string,
  onEnvelope: (envelope: TraceLinkEnvelope) => void,
): Promise<number | undefined> {
  const read = envelopeReader(onEnvelope);
  const receiver = new URL(ingestUrl);
  return listenDuringRun((req, res) => {
    // Only the path comes from the app. Resolving it against the receiver's URL
    // would let `//host/` pick where the request goes.
    const [path = "/", ...query] = (req.url ?? "/").split(/(?=\?)/);
    const isIngest = INGEST_PATH_RE.test(path);
    const otlpPath = OTLP_PATH_RE.exec(path)?.[0] ?? "";
    const targetPath = isIngest ? receiver.pathname + otlpPath : path;
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      // The receiver refuses a larger body.
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    const forwarded = request(
      {
        ...urlToHttpOptions(receiver),
        path: targetPath + query.join(""),
        // A kept-alive connection can close just as it is reused, which would
        // lose the envelope.
        agent: false,
        headers: req.headers,
        method: req.method,
      },
      (answer) => {
        const status = answer.statusCode ?? 502;
        res.writeHead(status, answer.headers);
        pipeline(answer, res, (error) => {
          if (error) logger.debug("Could not answer the app", error);
        });
        if (isIngest && req.method === "POST" && status === 200) {
          read({
            body: Buffer.concat(chunks),
            contentType: req.headers["content-type"],
            encoding: req.headers["content-encoding"],
            receiverUrl: ingestUrl + otlpPath,
          }).catch((error: unknown) =>
            logger.debug("Could not read what the app sent", error),
          );
        }
      },
    );
    pipeline(req, forwarded, (error) => {
      if (!error) return;
      logger.debug("Could not forward what the app sent", error);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });
}
