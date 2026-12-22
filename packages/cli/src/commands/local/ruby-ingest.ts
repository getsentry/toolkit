/**
 * An ingest URL that works for the Ruby SDK. Up to at least 7.3.0 it keeps only
 * the host and port of SENTRY_SPOTLIGHT and posts to `/stream`, so the path of a
 * session or an app is lost. A port of its own identifies the app instead.
 */

import { request } from "node:http";
import { pipeline } from "node:stream";
import { logger } from "../../lib/logger.js";
import { listenDuringRun } from "./run-listener.js";

/**
 * Forward every request on a new loopback port to `ingestUrl`, whatever its
 * path, and return that port's URL. The Host header stays the one the app
 * used: the receiver recognizes spans of the app's own deliveries by it.
 *
 * Returns undefined when it can't listen.
 */
export async function startRubyIngest(
  ingestUrl: string,
): Promise<string | undefined> {
  const port = await listenDuringRun((req, res) => {
    const forwarded = request(
      ingestUrl,
      // A kept-alive connection can close just as it is reused, which would
      // lose the envelope.
      { agent: false, headers: req.headers, method: req.method },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        pipeline(answer, res, (error) => {
          if (error) logger.debug("Could not answer the Ruby SDK", error);
        });
      },
    );
    pipeline(req, forwarded, (error) => {
      if (!error) return;
      logger.debug("Could not forward an envelope of the Ruby SDK", error);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });
  return port === undefined ? undefined : `http://127.0.0.1:${port}/stream`;
}
