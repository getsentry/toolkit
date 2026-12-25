/**
 * A loopback port for one app of a `local run`, which forwards what the app
 * sends to its receiver or session.
 *
 * SDK envelopes don't say which process sent them, so the port is what tells
 * the run's apps apart. It works with a receiver or daemon of any version, and
 * with SDKs that keep only the host and port of SENTRY_SPOTLIGHT, as
 * sentry-ruby does up to at least 7.3.0.
 *
 * The app gets the port as both SENTRY_SPOTLIGHT and SENTRY_DSN, since SDKs
 * read either or both. What an SDK sends to both is forwarded once.
 */

import { createHash } from "node:crypto";
import { type IncomingMessage, request, type RequestListener } from "node:http";
import { pipeline } from "node:stream";
import { urlToHttpOptions } from "node:url";
import { logger } from "../../lib/logger.js";
import { frameItems } from "./envelope.js";
import {
  contentEncoding,
  decompressBody,
  ingestReceiverEnvelope,
} from "./receiver-ingest.js";
import { createLocalRetentionBuffer } from "./retention-buffer.js";
import { listenDuringRun } from "./run-listener.js";
import { MAX_BODY_BYTES } from "./server.js";
import type { TraceLinkEnvelope } from "./trace-links.js";

/** Where SDKs post: the URL they got, or `/api/<project>/envelope/` of a DSN. */
const INGEST_PATH_RE = /^\/(?:stream|api)(?:\/|$)/;

/** Where SDKs post envelopes for a DSN, after the DSN's own path. */
const DSN_PATH_RE = /\/api\/[^/]+\/envelope\/?$/;

/** What OTLP exporters append to the URL they got. */
const OTLP_PATH_RE = /\/v1\/(traces|logs)\/?$/;

/** Where the app port of a container listens, and how the container names it. */
export type AppPortForContainer = {
  address: string;
  /** The port to use when it is free. */
  port: number;
  /** The host in the URL that the container gets. */
  host: string;
};

/** Who an app port is for, and who else gets what arrives there. */
type AppPortOptions = {
  container?: AppPortForContainer | undefined;
  /** URL of another receiver that gets a copy. */
  copyTo?: string | undefined;
};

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

/** How long the other receiver may take for a copy. */
const COPY_TIMEOUT_MS = 5000;

/** How many envelopes to remember while a second copy may still come. */
const MAX_AWAITED_COPIES = 1000;

/**
 * Tells the second copy of an envelope: one with the same items that arrived
 * the other way, through the DSN or as SENTRY_SPOTLIGHT. An app that sends equal
 * items twice the same way keeps both, and so does one whose copies differ.
 */
function createCopyFilter(): (body: Buffer, viaDsn: boolean) => boolean {
  // Copies seen through the DSN minus those seen through SENTRY_SPOTLIGHT.
  const balances = new Map<string, number>();
  return (body, viaDsn) => {
    const hash = createHash("sha256");
    let hasItems = false;
    for (const item of frameItems(body, body.indexOf("\n") + 1) ?? []) {
      // SDKs add these only to what they send to the DSN.
      if (item.header.type === "client_report") continue;
      hasItems = true;
      hash.update(item.headerBytes).update("\n").update(item.bytes);
    }
    if (!hasItems) return false;
    const key = hash.digest("base64");
    const before = balances.get(key) ?? 0;
    const after = before + (viaDsn ? 1 : -1);
    balances.delete(key);
    if (after !== 0) balances.set(key, after);
    const [oldest] = balances.keys();
    if (balances.size > MAX_AWAITED_COPIES && oldest !== undefined) {
      balances.delete(oldest);
    }
    return Math.abs(after) < Math.abs(before);
  };
}

/** A request's body, or undefined when it is larger than the receiver takes. */
async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  return size <= MAX_BODY_BYTES ? Buffer.concat(chunks) : undefined;
}

/**
 * Forward everything sent to a new loopback port to `ingestUrl`, and call
 * `onEnvelope` with each envelope that arrived there. The Host header stays
 * the one the app used: the receiver recognizes spans of the app's own
 * deliveries by it.
 *
 * With `copyTo`, another receiver gets a copy of each delivery. The app never
 * waits for it, and doesn't learn when it fails.
 *
 * A container's port can be reached from every container on the machine, so it
 * takes only what SDKs and exporters post, and a browser's preflight. The
 * receiver answers only loopback, so what it forwards names loopback as its
 * Host.
 *
 * Returns the port, or undefined when it can't listen.
 */
export function startAppPort(
  ingestUrl: string,
  onEnvelope: (envelope: TraceLinkEnvelope) => void,
  { container, copyTo }: AppPortOptions = {},
): Promise<number | undefined> {
  const read = envelopeReader(onEnvelope);
  const isCopy = createCopyFilter();
  const receiver = new URL(ingestUrl);

  /** Whether a delivery already arrived the other way. */
  const arrivedBefore = async (
    body: Buffer,
    encodingHeader: string | undefined,
    path: string,
  ): Promise<boolean> => {
    const encoding = contentEncoding(encodingHeader);
    if (encoding === 415) return false;
    const plain = await decompressBody(body, encoding);
    if (!Buffer.isBuffer(plain)) return false;
    try {
      return isCopy(plain, DSN_PATH_RE.test(path));
    } catch (error) {
      logger.debug("Could not read an envelope to find its copy", error);
      return false;
    }
  };

  const forward = async (
    ...[req, res]: Parameters<RequestListener>
  ): Promise<void> => {
    // Only the path comes from the app. Resolving it against the receiver's URL
    // would let `//host/` pick where the request goes.
    const [path = "/", ...query] = (req.url ?? "/").split(/(?=\?)/);
    const isDelivery = INGEST_PATH_RE.test(path) && req.method === "POST";
    const isPreflight = INGEST_PATH_RE.test(path) && req.method === "OPTIONS";
    if (container && !(isDelivery || isPreflight)) {
      res.writeHead(404).end();
      return;
    }
    const otlpPath = OTLP_PATH_RE.exec(path)?.[0] ?? "";
    const targetPath = INGEST_PATH_RE.test(path)
      ? receiver.pathname + otlpPath
      : path;
    const body = await readBody(req);
    if (!body) {
      res.writeHead(413).end();
      return;
    }
    const encoding = req.headers["content-encoding"];
    if (
      isDelivery &&
      !otlpPath &&
      (await arrivedBefore(body, encoding, path))
    ) {
      res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
      return;
    }
    const options = {
      // A kept-alive connection can close just as it is reused, which would
      // lose the envelope.
      agent: false,
      headers: container
        ? { ...req.headers, host: receiver.host }
        : req.headers,
      method: req.method,
    };
    if (isDelivery && copyTo) {
      request(
        copyTo + otlpPath + query.join(""),
        { ...options, signal: AbortSignal.timeout(COPY_TIMEOUT_MS) },
        (answer) => answer.resume(),
      )
        .on("error", (error) =>
          logger.debug("Could not copy what the app sent", error),
        )
        .end(body);
    }
    const forwarded = request(
      {
        ...urlToHttpOptions(receiver),
        ...options,
        path: targetPath + query.join(""),
      },
      (answer) => {
        const status = answer.statusCode ?? 502;
        res.writeHead(status, answer.headers);
        pipeline(answer, res, (error) => {
          if (error) logger.debug("Could not answer the app", error);
        });
        if (isDelivery && status === 200) {
          read({
            body,
            contentType: req.headers["content-type"],
            encoding,
            receiverUrl: ingestUrl + otlpPath,
          }).catch((error: unknown) =>
            logger.debug("Could not read what the app sent", error),
          );
        }
      },
    );
    forwarded.on("error", (error) => {
      logger.debug("Could not forward what the app sent", error);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    forwarded.end(body);
  };

  return listenDuringRun((req, res) => {
    forward(req, res).catch((error: unknown) => {
      logger.debug("Could not read a request of the app", error);
      res.destroy();
    });
  }, container);
}
