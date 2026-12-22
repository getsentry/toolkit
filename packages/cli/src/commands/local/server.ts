import { sentry } from "../../lib/app-identity.js";
import { detectDevCommand } from "../../lib/dev-script.js";
import {
  choiceParser,
  parseBindHost,
  parseText,
  textParser,
} from "../../lib/completion-target.js";
import {
  isHostedUiOrigin,
  LOCAL_OVERSIZED_EVENT,
  LOCAL_PROCESS_COMMAND_EVENT,
  LOCAL_SESSION_EVENT,
  type LocalProcessCommand,
} from "./viewer-protocol.js";
export { isHostedUiOrigin } from "./viewer-protocol.js";
import {
  isLoopbackAddressed,
  isLoopbackHost,
  LOOPBACK_ORIGIN_RE,
} from "./loopback.js";
import { mountLocalSentryApi, receiverSource } from "./sentry-api.js";
import {
  ALLOWED_ORIGIN_FLAG,
  createAllowedOrigins,
  isAllowedOrigin,
  validateAllowedOriginsScope,
  warnAllowedOriginsIgnored,
} from "./allowed-origins.js";
/**
 * sentry local serve
 *
 * Start a local development server that captures Sentry SDK envelopes,
 * or attach to one already running on the same port.
 *
 * On startup the command probes `http://<host>:<port>/health`. If a Local or
 * Spotlight receiver is already listening, the command attaches as an SSE
 * consumer and tails events from it. Any other server there is an error.
 * Otherwise it starts its own Hono HTTP server.
 *
 * The command runs until interrupted (Ctrl-C / SIGTERM).
 */

import type { Server } from "node:http";
import { connect } from "node:net";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { serve } from "@hono/node-server";
import {
  ingestReceiverEnvelope,
  ingestResponse,
  MAX_DECODED_BYTES,
  onOversizedEnvelope,
  readReceiverBody,
  receiverEnvelopeId,
  reportIngestStatus,
  type ReceiverEnvelope,
  type ReceiverBuffer,
} from "./receiver-ingest.js";
import { type Context, Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import type { SentryContext } from "../../context.js";
import { buildCommand, numberParser } from "../../lib/command.js";
import {
  PORT_HELD_BY_DAEMON_FIELD,
  PORT_IN_USE_FIELD,
  ValidationError,
} from "../../lib/errors.js";
import { redactCredentialText } from "../../lib/credential-redaction.js";
import { bold } from "../../lib/formatters/colors.js";
import type {
  FilterValue,
  FormatValue,
  ReplayTracker,
} from "../../lib/formatters/local.js";
import {
  FILTER_VALUES,
  FORMAT_VALUES,
  printLocalViewerHint,
  createReplayTracker,
  formatEnvelopeLines,
  formatEnvelopeLinesJson,
  formatItem,
  formatItemJson,
  isItemIncluded,
  SENTRY_CONTENT_TYPE,
} from "../../lib/formatters/local.js";
import { logger, printLine } from "../../lib/logger.js";
import { LocalObservationSchema } from "../../generated/output-schemas/local.js";
import type { LocalObservation } from "../../output-schemas/local.js";
import {
  formatLocalServerUrl,
  getLocalUiConnectionUrl,
  openLocalUiIfRequested,
  validateOpenHost,
  validateSessionHost,
} from "./ui.js";

import {
  createLocalRetentionBuffer,
  type LocalRetentionBuffer,
  OPTIONAL_MAX_ENVELOPES_FLAG,
  RetentionLimitError,
  validateMaxEnvelopes,
} from "./retention-buffer.js";
import { LOCAL_RETENTION_EVENT } from "./retention-limits.js";
import { tailShowsContainer, tailShowsEnvelope } from "./output-capture.js";
import { findProcessCompose } from "./process-compose.js";
import type { TraceLinkEnvelope } from "./trace-links.js";
import { createRecordStream } from "../../lib/record-stream.js";

/** Default port for the local dev server. */
export const DEFAULT_PORT = 8969;

/**
 * Value advertised in the `X-Powered-By` response header.
 *
 * Spotlight clients (the desktop app, the browser overlay) probe `/health` and
 * treat a sidecar as present only when this exact header value comes back —
 * without it they assume
 * no sidecar is running, try to start their own on the same port, fail with
 * EADDRINUSE, and report "not connected" even though this server is happily
 * receiving envelopes.
 */
export const SERVER_IDENTIFIER = "spotlight-by-sentry";

/** Trailing carriage return — stripped from SSE lines. */
const CR_RE = /\r$/;

/** Maximum ingest body size (10 MB). Rejects oversized payloads early. */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

/** Shortest gap between two oversized-envelope warnings in one terminal. */
const OVERSIZED_WARNING_INTERVAL_MS = 5000;

/**
 * Flush for each foreground receiver's oversized-envelope warning. The count it
 * holds back would be lost if the CLI exits within the interval, so the
 * receiver's HTTP server runs it on close.
 */
const receiverShutdownFlushes = new WeakMap<Hono, () => void>();

/** Warns about envelopes rejected as too large (HTTP 413). */
type OversizedEnvelopeWarning = {
  /** Report one rejected envelope. */
  warn: () => void;
  /** Print the count of envelopes held back since the last line, if any. */
  flush: () => void;
};

/**
 * Warn about envelopes rejected as too large (HTTP 413). SDKs drop them
 * without retrying, so this is the only sign they were lost. The first one
 * prints right away; more within {@link OVERSIZED_WARNING_INTERVAL_MS} are
 * counted and printed as one line when the interval ends.
 */
function createOversizedEnvelopeWarning(): OversizedEnvelopeWarning {
  const limit = `${MAX_BODY_BYTES / 1024 / 1024} MiB ingest limit (${MAX_DECODED_BYTES / 1024 / 1024} MiB decompressed)`;
  let quietUntil = Number.NEGATIVE_INFINITY;
  let held = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (held === 0) return;
    const count = held;
    held = 0;
    quietUntil = Date.now() + OVERSIZED_WARNING_INTERVAL_MS;
    logger.warn(
      `Dropped ${count} more ${count === 1 ? "envelope" : "envelopes"} over the ${limit}.`,
    );
  };

  const warn = () => {
    const now = Date.now();
    if (now < quietUntil) {
      held += 1;
      if (timer === undefined) {
        timer = setTimeout(flush, quietUntil - now);
        // A pending count must never keep the CLI alive.
        timer.unref();
      }
      return;
    }
    quietUntil = now + OVERSIZED_WARNING_INTERVAL_MS;
    logger.warn(
      `Dropped an envelope over the ${limit}. SDKs do not retry it, so its events are lost.`,
    );
  };

  return { warn, flush };
}

/**
 * Parse and validate a `--format` value.
 * Accepts: human, json.
 */
export function parseFormat(value: string): FormatValue {
  const lower = value.toLowerCase();
  if (!FORMAT_VALUES.includes(lower as FormatValue)) {
    throw new ValidationError(
      `Invalid format "${value}". Valid values: ${FORMAT_VALUES.join(", ")}`,
      "format",
    );
  }
  return lower as FormatValue;
}

/**
 * Parse and validate a `--filter` value.
 * Accepts the canonical names: error, transaction, logger.
 */
export function parseFilter(value: string): FilterValue {
  const lower = value.toLowerCase();
  if (!FILTER_VALUES.includes(lower as FilterValue)) {
    throw new ValidationError(
      `Invalid filter "${value}". Valid values: ${FILTER_VALUES.join(", ")}`,
      "filter",
    );
  }
  return lower as FilterValue;
}

type LocalFlags = {
  /** Omitted unless the user passed `--port`; serve then uses {@link DEFAULT_PORT}. */
  readonly port?: number;
  readonly host: string;
  readonly quiet: boolean;
  readonly filter: FilterValue[];
  /** Set from `-F json` too, like `info --config-status-json` does */
  json: boolean;
  readonly fields?: string[];
  /** Hidden: `-F json` is `--json`. */
  readonly format: FormatValue;
  readonly attributes: boolean;
  readonly open: boolean;
  readonly session?: string;
  readonly "max-envelopes"?: number;
  readonly "allowed-origin"?: readonly string[];
  readonly otlp?: boolean;
};

/**
 * A bare `sentry local` runs the project's dev command, as `sentry local run`
 * does, when it detects one; otherwise it serves. `--quiet` and `--otlp`
 * have no `run` spelling, so they keep serving. An explicit `local serve` always serves.
 *
 * @returns Whether the dev command ran
 */
export async function runsDetectedCommand(
  context: SentryContext,
  flags: LocalFlags,
): Promise<boolean> {
  const prefix = context.commandPrefix;
  if (flags.quiet || flags.otlp || prefix?.at(-1) !== "local") {
    return false;
  }
  if (
    !(findProcessCompose(context.cwd) || (await detectDevCommand(context.cwd)))
  ) {
    return false;
  }
  // run.ts imports this file
  const { runCommand } = await import("./run.js");
  const run = (await runCommand.loader()) as unknown as (
    this: SentryContext,
    runFlags: object,
  ) => Promise<void>;
  await run.call(context, {
    ...flags,
    verify: false,
    timeout: 0,
    "capture-output": false,
  });
  return true;
}

/**
 * Validate a port number from `--port`.
 *
 * Hard-fails on out-of-range values so users get a clean error rather than
 * a `listen EADDRNOTAVAIL` from the kernel.
 */
export function parsePort(value: string): number {
  const port = numberParser(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new ValidationError(
      `Invalid port: ${value}. Must be an integer between 0 and 65535.`,
      "port",
    );
  }
  return port;
}

export { isLoopbackHost } from "./loopback.js";

/**
 * Read Spotlight's `__spotlight_envelope_id` envelope header as a string.
 * Spotlight stores a `uuidv7` UUID object there, which renders through its
 * own `toString()`.
 */
export function spotlightEnvelopeId(header: Record<string, unknown>): string {
  const id = header["__spotlight_envelope_id"] as
    | { toString(): string }
    | null
    | undefined;
  return id == null ? "" : id.toString();
}

type LocalReceiverOptions = {
  /**
   * Set when the receiver itself is loopback-bound: enables stateful UI
   * routes, and refuses requests not addressed to loopback, except ingest.
   */
  uiActions?: boolean;
  retention?: LocalRetentionBuffer;
  /** `--allowed-origin` values, trusted like loopback origins. */
  allowedOrigins?: readonly string[] | undefined;
};

function isHostedUiStreamRequest(request: {
  method: string;
  path: string;
  header: (name: string) => string | undefined;
}): boolean {
  if (
    !isHostedUiOrigin(request.header("origin")) ||
    request.path !== "/stream"
  ) {
    return false;
  }

  return (
    request.method === "GET" ||
    (request.method === "OPTIONS" &&
      request.header("access-control-request-method") === "GET")
  );
}

/** The receiver's ingest paths, which take `POST`: envelopes and OTLP/HTTP. */
const INGEST_PATH_RE =
  /^\/(?:stream(?:\/app\/[^/]+(?:\/stream)?)?|stream(?:\/app\/[^/]+)?\/v1\/(?:traces|logs)\/?|api\/[^/]+\/envelope\/?)$/;

/**
 * The ingest URL for one app of a `local run`, under the URL its receiver or
 * session takes envelopes on. SDK envelopes don't say which process sent them,
 * and SDKs keep a URL's path (Node.js drops its query), so the path is what
 * tells apps apart.
 */
export function appIngestUrl(ingestUrl: string, app: string): string {
  return `${ingestUrl}/app/${encodeURIComponent(app)}`;
}

/** The `/health` header of receivers and daemons that take per-app paths. */
export const APP_PATHS_HEADER = "X-Sentry-Local-App-Paths";

/**
 * Whether the receiver or daemon at `url` takes {@link appIngestUrl} paths and
 * names the sender on its stream. An older one answers those paths with a 404,
 * which would lose the app's telemetry.
 */
export async function takesAppPaths(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/health`, {
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
    });
    await res.body?.cancel();
    return res.headers.has(APP_PATHS_HEADER);
  } catch (error) {
    logger.debug(`Could not ask ${url} whether it takes app paths`, error);
    return false;
  }
}

/** An SDK or OTLP exporter sending telemetry, or a browser's preflight for it. */
function isIngestRequest(request: {
  method: string;
  path: string;
  header: (name: string) => string | undefined;
}): boolean {
  return (
    INGEST_PATH_RE.test(request.path) &&
    (request.method === "POST" ||
      (request.method === "OPTIONS" &&
        request.header("access-control-request-method") === "POST"))
  );
}

/**
 * Build the Hono application.
 *
 * CORS is restricted to localhost origins, the origins the user listed with
 * `--allowed-origin`, and the production/current-preview Sentry Local UIs.
 * Dev stacks send from arbitrary `localhost:*` ports (Vite, Next, Astro,
 * etc.). The hosted UIs may read only the SSE envelope stream.
 */

/**
 * Build a subscriber callback that serializes envelopes to an SSE stream.
 *
 * @param stream - Hono SSE stream to write to
 * @param useBase64 - Whether the client requested the `;base64` event-type
 *   suffix (via `?base64` on `/stream`). Spotlight UI clients use the suffix
 *   to pick their decode path, so it must be echoed back or they drop events.
 */
export function buildSSEHandler(
  stream: {
    writeSSE: (event: {
      id?: string;
      event?: string;
      data: string;
    }) => Promise<void>;
  },
  useBase64 = false,
) {
  const base64Indicator = useBase64 ? ";base64" : "";
  return (container: ReceiverEnvelope) => {
    try {
      const envelopeId = receiverEnvelopeId(container);
      const parsed = container.getParsedEnvelope();
      let data: string;
      try {
        data = parsed
          ? JSON.stringify(parsed.envelope)
          : container.getData().toString("utf8");
      } catch {
        logger.debug(
          "Local receiver is streaming raw data because decoded JSON could not serialize.",
        );
        data = container.getData().toString("utf8");
      }
      stream
        .writeSSE({
          ...(envelopeId ? { id: envelopeId } : {}),
          event: `${container.getContentType()}${base64Indicator}`,
          data,
        })
        .catch((err: unknown) => {
          logger.debug(
            `SSE write failed (client likely disconnected): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });
    } catch (err) {
      logger.debug(
        `SSE serialize failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };
}

export function buildApp(
  buffer: ReceiverBuffer,
  { uiActions = false, retention, allowedOrigins }: LocalReceiverOptions = {},
): Hono {
  const app = new Hono();
  const allowed = createAllowedOrigins(allowedOrigins);
  const isTrustedOrigin = (origin: string) =>
    LOOPBACK_ORIGIN_RE.test(origin) || isAllowedOrigin(allowed, origin);

  const hostedRetentionCors = cors({
    origin: (origin) => (isHostedUiOrigin(origin) ? origin : null),
    allowMethods: ["POST", "OPTIONS"],
    allowHeaders: ["Content-Type"],
  });

  app.use("*", async (c, next) => {
    c.header("X-Powered-By", SERVER_IDENTIFIER);
    await next();
  });

  // A loopback-bound receiver answers only requests addressed to loopback,
  // like the daemon, except SDK ingest, which a container may address as
  // `host.docker.internal` or a tunnel by its own hostname. A receiver bound
  // to another interface accepts every authority on that interface.
  if (uiActions)
    app.use("*", async (c, next) => {
      if (
        !isIngestRequest(c.req) &&
        !isLoopbackAddressed(c.req.url, c.req.header("host"))
      )
        return c.body(null, 403);
      await next();
      return;
    });

  const localhostCors = cors({
    origin: (origin) => (isTrustedOrigin(origin) ? origin : null),
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: [
      "Content-Type",
      "Content-Encoding",
      "User-Agent",
      "Last-Event-ID",
    ],
  });
  const hostedStreamCors = cors({
    origin: (origin) => (isHostedUiOrigin(origin) ? origin : null),
    allowMethods: ["GET", "OPTIONS"],
    allowHeaders: ["Last-Event-ID"],
  });

  app.use("*", async (c, next) => {
    const requestOrigin = c.req.header("origin") ?? "";
    const hostedUiOrigin = isHostedUiOrigin(requestOrigin);
    const hostedStreamRequest = isHostedUiStreamRequest(c.req);

    const hostedRetentionRequest =
      hostedUiOrigin &&
      uiActions &&
      retention &&
      c.req.path === "/retention" &&
      (c.req.method === "POST" ||
        (c.req.method === "OPTIONS" &&
          c.req.header("access-control-request-method") === "POST"));
    // CORS alone cannot stop simple POSTs. Hosted viewers may only read the
    // stream or change its validated retention limit; other controls stay local.
    if (hostedUiOrigin && !hostedStreamRequest && !hostedRetentionRequest) {
      return c.body(null, 403);
    }

    if (!hostedStreamRequest && !hostedRetentionRequest) {
      // A listed origin can be a tunnel or LAN host, which Chrome treats as
      // less private than loopback and preflights with this header.
      if (
        c.req.method === "OPTIONS" &&
        c.req.header("access-control-request-private-network") === "true" &&
        isAllowedOrigin(allowed, requestOrigin)
      ) {
        c.header("Access-Control-Allow-Private-Network", "true");
      }
      return await localhostCors(c, next);
    }

    if (c.req.method === "OPTIONS") {
      const isPrivateNetworkRequest =
        c.req.header("access-control-request-private-network") === "true";
      c.header("Access-Control-Allow-Origin", requestOrigin);
      c.header(
        "Access-Control-Allow-Methods",
        hostedRetentionRequest ? "POST, OPTIONS" : "GET, OPTIONS",
      );
      c.header(
        "Access-Control-Allow-Headers",
        hostedRetentionRequest ? "Content-Type" : "Last-Event-ID",
      );
      if (isPrivateNetworkRequest) {
        c.header("Access-Control-Allow-Private-Network", "true");
      }
      c.header(
        "Vary",
        [
          "Origin",
          "Access-Control-Request-Headers",
          ...(isPrivateNetworkRequest
            ? ["Access-Control-Request-Private-Network"]
            : []),
        ].join(", "),
      );
      return c.body(null, 204);
    }

    return hostedRetentionRequest
      ? await hostedRetentionCors(c, next)
      : await hostedStreamCors(c, next);
  });

  app.get("/health", (c) => {
    c.header(APP_PATHS_HEADER, "1");
    return c.text("OK");
  });

  // The receiver serves no UI. Send a browser that opens it to the hosted
  // viewer, connected to this receiver, as the "View events at" link does.
  app.get("/", (c) => {
    const viewerUrl = getLocalUiConnectionUrl(c.req.url);
    return viewerUrl ? c.redirect(viewerUrl) : c.notFound();
  });

  // These endpoints deliberately describe and manage only the in-memory
  // receiver session. Only validated retention updates are available to the
  // trusted hosted viewer; other controls require a loopback-served Local UI.
  app.get("/capabilities", (c) =>
    uiActions
      ? c.json({
          actions: { clear: true, envelope: true },
          retention: "session",
          ...retention?.getSettings(),
        })
      : c.body(null, 403),
  );

  app.post("/retention", async (c) => {
    const origin = c.req.header("origin");
    if (
      !uiActions ||
      !retention ||
      (origin && !isTrustedOrigin(origin) && !isHostedUiOrigin(origin))
    )
      return c.body(null, 403);
    const input: unknown = await c.req.json().catch(() => undefined);
    const value =
      typeof input === "object" && input !== null && "maxEnvelopes" in input
        ? input.maxEnvelopes
        : undefined;
    try {
      validateMaxEnvelopes(value);
      await retention.resize(value);
      return c.json(retention.getSettings());
    } catch (error) {
      if (error instanceof RetentionLimitError)
        return c.json({ error: error.message }, error.status);
      throw error;
    }
  });

  app.delete("/clear", (c) => {
    if (!uiActions) {
      return c.body(null, 403);
    }
    buffer.clear();
    return c.body(null, 204);
  });

  app.get("/envelope/:id", (c) => {
    if (!uiActions) {
      return c.body(null, 403);
    }
    try {
      const container = buffer.read({
        envelopeId: c.req.param("id"),
      })[0];
      if (!container) {
        return c.body(null, 404);
      }
      return new Response(new Uint8Array(container.getData()), {
        headers: { "Content-Type": container.getContentType() },
      });
    } catch (err) {
      logger.debug(
        `Envelope lookup failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return c.body(null, 404);
    }
  });

  // This receiver runs in the foreground command, so it warns in its terminal.
  const oversized = createOversizedEnvelopeWarning();
  onOversizedEnvelope(buffer, oversized.warn);
  receiverShutdownFlushes.set(app, oversized.flush);
  const ingest = async (c: Context) => {
    const body = await readReceiverBody(c.req.raw, MAX_BODY_BYTES);
    if (typeof body === "number") {
      reportIngestStatus(buffer, body);
      return c.body(null, body);
    }
    // Browser SDKs using sendBeacon() set Content-Type to text/plain to
    // avoid CORS preflight. Detect this via the sentry_client query param
    // and override to the canonical Sentry envelope content type.
    let contentType = c.req.header("content-type") ?? "";
    if (
      c.req.query("sentry_client")?.startsWith("sentry.javascript.browser") &&
      c.req.header("origin")
    ) {
      contentType = SENTRY_CONTENT_TYPE;
    }
    const contentEncoding = c.req.header("content-encoding");
    const userAgent = c.req.header("user-agent");

    const result = await ingestReceiverEnvelope(buffer, {
      body,
      encoding: contentEncoding,
      contentType,
      receiverUrl: c.req.url,
      userAgent,
      sender: c.req.param("app"),
    });

    reportIngestStatus(buffer, result);
    return ingestResponse(c, result);
  };

  app.post("/stream", ingest);
  app.post("/stream/app/:app", ingest);
  // PHP's Spotlight transport adds `/stream` to the URL.
  app.post("/stream/app/:app/stream", ingest);
  app.post("/api/:projectId/envelope/", ingest);
  app.post("/api/:projectId/envelope", ingest);

  // OTLP/HTTP exporters take `/stream`, or their app's path, as their
  // endpoint and append `/v1/<signal>`, as for a session URL.
  for (const signal of ["traces", "logs"] as const)
    for (const path of [
      `/stream/v1/${signal}`,
      `/stream/v1/${signal}/`,
      `/stream/app/:app/v1/${signal}`,
      `/stream/app/:app/v1/${signal}/`,
    ])
      app.post(path, async (c: Context) => {
        const { ingestOtlp, otlpResponse } = await import("./otlp.js");
        const outcome = await ingestOtlp(buffer, signal, {
          body: await readReceiverBody(c.req.raw, MAX_BODY_BYTES),
          contentType: c.req.header("content-type"),
          encoding: c.req.header("content-encoding"),
          receiverUrl: c.req.url,
          userAgent: c.req.header("user-agent"),
          sender: c.req.param("app"),
        });
        return otlpResponse(c, outcome);
      });

  /**
   * SSE stream — overlay / UI clients connect here to receive a
   * live feed of envelopes. The SSE event format:
   *   - `event` is the content type (e.g., "application/x-sentry-envelope"),
   *     suffixed with `;base64` when the client passed `?base64`
   *   - `id` is the envelope UUID (enables reconnection)
   *   - `data` is the parsed envelope JSON ([header, items])
   */
  app.get("/stream", (c) => {
    // Presence, not value: clients connect with a bare `?base64` as often
    // as `?base64=1`, so an empty string still means "yes".
    const useBase64 = c.req.query("base64") !== undefined;
    return streamSSE(c, async (stream) => {
      const lastEventId = c.req.header("Last-Event-ID");
      const onEnvelope = buildSSEHandler(stream, useBase64);
      const sendSettings = (settings: {
        maxEnvelopes: number;
        retainedEnvelopes: number;
      }) => {
        void stream
          .writeSSE({
            event: LOCAL_RETENTION_EVENT,
            data: JSON.stringify(settings),
          })
          .catch((error) =>
            logger.debug("Local retention stream closed", error),
          );
      };
      const unsubscribeSettings =
        retention && c.req.query("retention") === "1"
          ? retention.subscribeSettings(sendSettings)
          : () => {};
      if (retention && c.req.query("retention") === "1")
        sendSettings(retention.getSettings());
      const readerId = buffer.subscribe(onEnvelope, lastEventId);
      const unsubscribeOversized = onOversizedEnvelope(buffer, () => {
        void stream
          .writeSSE({ event: LOCAL_OVERSIZED_EVENT, data: "{}" })
          .catch((error) => logger.debug("Local stream closed", error));
      });

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          buffer.unsubscribe(readerId);
          unsubscribeSettings();
          unsubscribeOversized();
          resolve();
        });
      });
    });
  });

  // The Sentry API of organization `@local`, served like `/stream` on whatever
  // interface the receiver listens on.
  mountLocalSentryApi(app, receiverSource(buffer));

  return app;
}

/**
 * Install signal handlers that stop the HTTP server on Ctrl-C / SIGTERM.
 *
 * Returns a Promise that resolves when shutdown is complete. The command
 * awaits this so the generator stays alive until the user interrupts.
 */
function waitForShutdown(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    let shuttingDown = false;
    const onSigint = () => shutdown("SIGINT");
    const onSigterm = () => shutdown("SIGTERM");

    function shutdown(signal: NodeJS.Signals) {
      if (shuttingDown) {
        // oxlint-disable-next-line sentry-cli/no-process-exit -- a second SIGINT/SIGTERM during shutdown.
        process.exit(0);
      }
      shuttingDown = true;
      logger.log(`Received ${signal}, shutting down...`);
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
      server.close(() => resolve());
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
    }

    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
  });
}

/**
 * Error for a listener port that another process holds. It is the user's
 * setup, not a CLI bug, so error reporting silences its field.
 */
export function portInUseError(
  port: number,
  holder = "another process",
): ValidationError {
  return new ValidationError(
    `Port ${port} is already in use by ${holder}. Stop it, or pass --port to use a different port.`,
    PORT_IN_USE_FIELD,
  );
}

/** Maximum retries on EADDRINUSE before giving up. */
const MAX_PORT_RETRIES = 3;

/** Delay between EADDRINUSE retries in milliseconds. */
const PORT_RETRY_DELAY_MS = 5000;

/** Maximum time spent waiting between listen attempts. */
export const PORT_RETRY_TIMEOUT_MS = MAX_PORT_RETRIES * PORT_RETRY_DELAY_MS;

/**
 * Try to start the HTTP server, retrying with backoff on EADDRINUSE.
 *
 * Retries up to `retries` times ({@link MAX_PORT_RETRIES} by default) with a
 * {@link PORT_RETRY_DELAY_MS} delay between attempts. Pass `retries: 0` to
 * fail on the first EADDRINUSE.
 */
export function tryListen(
  app: Hono,
  port: number,
  hostname: string,
  { retries = MAX_PORT_RETRIES }: { retries?: number } = {},
): Promise<{ server: Server; port: number }> {
  let attempts = 0;

  const attempt = (): Promise<{ server: Server; port: number }> =>
    new Promise((resolve, reject) => {
      const server = serve({
        fetch: app.fetch,
        port,
        hostname,
      }) as unknown as Server;

      server.once("listening", () => {
        // Print held-back drop counts before the process can exit.
        const flush = receiverShutdownFlushes.get(app);
        if (flush) server.once("close", flush);
        const addr = server.address();
        const boundPort = typeof addr === "object" && addr ? addr.port : port;
        resolve({ server, port: boundPort });
      });
      server.once("error", (err: NodeJS.ErrnoException) => {
        server.close();
        if (err.code === "EADDRINUSE") {
          attempts += 1;
          if (attempts > retries) {
            reject(portInUseError(port));
            return;
          }
          logger.warn(
            `Port ${port} is in use, retrying in ${PORT_RETRY_DELAY_MS / 1000}s (attempt ${attempts}/${retries})...`,
          );
          resolve(sleep(PORT_RETRY_DELAY_MS).then(attempt));
          return;
        }
        reject(err);
      });
    });

  return attempt();
}

/**
 * Ask `${url}/health` who holds the port:
 * - `none`: the connection was refused, so nothing listens there, or the
 *   address cannot be reached at all, which the bind then reports itself.
 * - `daemon`: a Sentry Local daemon.
 * - `receiver`: a Local or Spotlight receiver, which sends the
 *   {@link SERVER_IDENTIFIER} header even on an error status.
 * - `foreign`: any other HTTP server, including one whose `/health`
 *   redirects, since the probe does not follow redirects.
 * - `unresponsive`: something accepted the connection but gave no HTTP
 *   answer in time: a silent or slow listener, a non-HTTP or TLS server.
 *
 * Port 0 asks the OS for a free port, so nothing holds it and it is not
 * probed. When fetch fails some other way, such as a port that fetch refuses
 * to dial ("bad port"), a plain TCP connect decides whether anything listens.
 */
export async function probeLocalHealth(
  url: string,
  timeoutMs: number,
): Promise<"none" | "daemon" | "receiver" | "foreign" | "unresponsive"> {
  const { hostname, port } = new URL(url);
  if (port === "0") return "none";
  let res: Response;
  try {
    res = await fetch(`${url}/health`, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    if (
      NO_HOLDER_CODES.has(fetchCauseCode(err)) ||
      (!timedOut &&
        !(await acceptsTcpConnection(hostname, Number(port || 80), timeoutMs)))
    ) {
      logger.debug(`No existing server at ${url}`, message);
      return "none";
    }
    logger.debug(`Server at ${url} gave no HTTP answer to /health`, message);
    return "unresponsive";
  }
  await res.body?.cancel();
  if (res.headers.get("X-Sentry-Local-Mode") === "daemon") return "daemon";
  if (res.headers.get("X-Powered-By") !== SERVER_IDENTIFIER) {
    logger.debug(
      `Server at ${url} answered /health with HTTP ${res.status} and is not a receiver`,
    );
    return "foreign";
  }
  if (!res.ok) {
    logger.debug(
      `Receiver at ${url} answered /health with HTTP ${res.status}; attaching anyway`,
    );
  }
  return "receiver";
}

/**
 * Check whether a receiver to attach to is already serving on the given URL.
 *
 * A receiver is recognized by its {@link SERVER_IDENTIFIER} header, not by a
 * 2xx: Spotlight's own sidecar can answer `/health` with a 5xx while still
 * holding the port and ingesting envelopes, and attaching to it is right.
 *
 * Only a refused connection counts as "no server". Any other holder, such as
 * `python -m http.server` or a listener that never answers `/health`, throws a
 * port-in-use error: attaching to it would lose every event.
 */
export async function isServerRunning(url: string): Promise<boolean> {
  const holder = await probeLocalHealth(url, 2000);
  if (holder === "daemon") {
    throw new ValidationError(
      "A Sentry Local daemon is using this port. Add --session <name> or choose another --port.",
      PORT_HELD_BY_DAEMON_FIELD,
    );
  }
  if (holder === "foreign" || holder === "unresponsive") {
    throw portInUseError(Number(new URL(url).port || 80));
  }
  return holder === "receiver";
}

/** Apply only an explicitly requested limit when attaching to an existing receiver. */
export async function configureExistingRetention(
  url: string,
  maxEnvelopes?: number,
): Promise<void> {
  if (maxEnvelopes === undefined) return;
  validateMaxEnvelopes(maxEnvelopes);
  let response: Response;
  try {
    response = await fetch(`${url}/retention`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxEnvelopes }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new ValidationError(
      "Could not configure retention on the existing receiver. Start a receiver with --max-envelopes on another port.",
      "max-envelopes",
    );
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const detail =
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "string"
        ? body.error
        : "The existing receiver does not support retention changes; choose another port.";
    throw new ValidationError(redactCredentialText(detail), "max-envelopes");
  }
  if (
    typeof body !== "object" ||
    body === null ||
    !("maxEnvelopes" in body) ||
    body.maxEnvelopes !== maxEnvelopes
  ) {
    throw new ValidationError(
      "The existing receiver did not confirm the requested retention limit; choose another port.",
      "max-envelopes",
    );
  }
}

/** Mutable state for the SSE line parser. */
type SSEParserState = {
  eventType: string;
  dataLines: string[];
  id: string;
};

/** Process a single SSE line, dispatching complete events via callback. */
export function feedSSELine(
  line: string,
  state: SSEParserState,
  onEvent: (type: string, data: string, id: string) => void,
): void {
  if (line.startsWith("event:")) {
    const value = line.slice(6);
    state.eventType = value.startsWith(" ") ? value.slice(1) : value;
  } else if (line.startsWith("data:")) {
    const value = line.slice(5);
    state.dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
  } else if (line.startsWith("id:")) {
    const value = line.slice(3);
    state.id = value.startsWith(" ") ? value.slice(1) : value;
  } else if (line === "" && state.dataLines.length > 0) {
    onEvent(state.eventType, state.dataLines.join("\n"), state.id);
    state.eventType = "";
    state.dataLines = [];
    state.id = "";
  }
}

/** Maximum SSE reconnection attempts before giving up. */
const SSE_MAX_RECONNECTS = 10;

/** Initial delay between SSE reconnection attempts (doubles each retry). */
const SSE_INITIAL_RETRY_MS = 1000;

/** Maximum delay between SSE reconnection attempts. */
const SSE_MAX_RETRY_MS = 30_000;

/** Options for consuming an SSE stream. */
export type ConsumeSSEOptions = {
  url: string;
  /** A full scoped stream URL, when consuming a daemon-owned session. */
  streamUrl?: string | undefined;
  activeFilters: ReadonlySet<FilterValue>;
  signal: AbortSignal;
  quiet?: boolean;
  useJson?: boolean;
  /** Takes each JSON record, for the command to yield. */
  onRecord?: JsonOutput["onRecord"];
  showAttributes?: boolean;
  /** Called with each decoded envelope, even when {@link quiet}. */
  onEnvelope?: ((envelope: TraceLinkEnvelope) => void) | undefined;
  /** Called with each command the daemon sends the run that holds a lease. */
  onProcessCommand?: ((command: LocalProcessCommand) => void) | undefined;
};

/** Check whether an error is an abort signal. */
function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

/**
 * Connect failures that mean nothing can hold the port: it was refused, the
 * host does not resolve, or the address is unreachable or not local. The
 * bind gives the accurate error for a bad --host, not "port in use".
 */
const NO_HOLDER_CODES = new Set<string | undefined>([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EADDRNOTAVAIL",
]);

/** Whether anything accepts a TCP connection at `hostname`:`port`. */
function acceptsTcpConnection(
  hostname: string,
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({
      host: hostname.replace(/^\[(.*)\]$/, "$1"),
      port,
      timeout: timeoutMs,
    });
    const done = (accepted: boolean) => {
      socket.destroy();
      resolve(accepted);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });
}

/** The `code` of a failed `fetch`'s cause, such as `ECONNREFUSED`. */
function fetchCauseCode(err: unknown): string | undefined {
  const cause = err instanceof Error ? err.cause : undefined;
  return cause instanceof Error &&
    "code" in cause &&
    typeof cause.code === "string"
    ? cause.code
    : undefined;
}

/** Whether a failed `fetch` found nothing listening at the address. */
export function isConnectionRefused(err: unknown): boolean {
  return fetchCauseCode(err) === "ECONNREFUSED";
}

/** Sleep with abort support, suppressing abort errors. */
async function sleepUnlessAborted(
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  try {
    await sleep(ms, undefined, { signal });
  } catch (err) {
    if (!isAbortError(err)) {
      throw err;
    }
  }
}

/**
 * Consume SSE events from an upstream server and print them.
 *
 * Reconnects automatically on connection loss with exponential backoff,
 * using `Last-Event-ID` to resume from where the stream left off.
 */
export async function consumeSSE(opts: ConsumeSSEOptions): Promise<void> {
  const oversized = createOversizedEnvelopeWarning();
  try {
    await consumeSSEWithWarning(opts, oversized.warn);
  } finally {
    // The tail is ending, so print any count still waiting for its interval.
    oversized.flush();
  }
}

async function consumeSSEWithWarning(
  opts: ConsumeSSEOptions,
  warnOversized: () => void,
): Promise<void> {
  const {
    url,
    streamUrl,
    activeFilters,
    signal,
    quiet = false,
    useJson = false,
    onRecord,
    showAttributes = false,
    onEnvelope,
    onProcessCommand,
  } = opts;
  let lastEventId: string | undefined;
  let retries = 0;
  let retryDelay = SSE_INITIAL_RETRY_MS;
  let hasConnectedBefore = false;
  // Reconnects resume the same tail, so a replay already shown stays shown.
  const replays = createReplayTracker();

  while (!signal.aborted) {
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    const result = await attemptSSEConnection({
      url,
      streamUrl,
      activeFilters,
      signal,
      quiet,
      useJson,
      onRecord,
      showAttributes,
      replays,
      onEnvelope,
      onProcessCommand,
      lastEventId,
      onId: (id) => {
        lastEventId = id;
      },
      onOversized: warnOversized,
    });

    // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort during the await; TS keeps the loop condition's narrowing
    if (signal.aborted || result === "retained") {
      return;
    }
    // A daemon keeps sessions in memory, so once it stops, this session can
    // never come back: retrying would only print reconnect lines forever
    // while the app sends telemetry nowhere.
    if (hasConnectedBefore && result === "session-gone") {
      logger.warn(
        "The Local daemon stopped or restarted, so this session is no longer capturing telemetry. Restart this command to capture into a new session.",
      );
      return;
    }
    // On the first attempt, both "no-connection" (HTTP error/no body) and
    // "error" (network failure) are fatal — the server doesn't exist.
    // After a previous successful connection, retry on any failure since
    // the server may be restarting.
    if (!hasConnectedBefore && result !== "connected-then-lost") {
      // `/health` answered but `/stream` never opened, so nothing will ever
      // be printed. Say so — `local run` keeps the child process going, and
      // without this it just looks like events stopped arriving.
      logger.warn(
        `Could not attach to the event stream at ${streamUrl ?? `${url}/stream`}`,
      );
      return;
    }
    // Reset backoff after a successful connection that later dropped,
    // so transient disconnects don't permanently exhaust the retry budget.
    if (result === "connected-then-lost") {
      hasConnectedBefore = true;
      retries = 0;
      retryDelay = SSE_INITIAL_RETRY_MS;
    }
    retries += 1;
    if (retries > SSE_MAX_RECONNECTS) {
      logger.warn(
        `SSE connection lost after ${SSE_MAX_RECONNECTS} reconnection attempts`,
      );
      return;
    }
    logger.info(
      `SSE connection lost, reconnecting in ${retryDelay / 1000}s...`,
    );
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await sleepUnlessAborted(retryDelay, signal);
    retryDelay = Math.min(retryDelay * 2, SSE_MAX_RETRY_MS);
  }
}

/**
 * Attempt a single SSE connection. Returns:
 * - `"no-connection"` if the server couldn't be reached or aborted
 * - `"connected-then-lost"` if a connection was established (got HTTP 200)
 *   but the stream ended or errored — eligible for reconnection
 * - `"retained"` after a session's final lifecycle message — never reconnect
 * - `"session-gone"` for a daemon session stream whose daemon refuses
 *   connections or no longer knows the session (HTTP 404)
 */
async function attemptSSEConnection(
  opts: ConsumeSSEOnceOptions,
): Promise<
  "no-connection" | "connected-then-lost" | "retained" | "session-gone"
> {
  const conn = { wasConnected: false };
  const augmented = {
    ...opts,
    onConnected: () => {
      conn.wasConnected = true;
    },
  };
  try {
    const completed = await consumeSSEOnce(augmented);
    if (completed === "retained" || completed === "session-gone")
      return completed;
    return completed ? "connected-then-lost" : "no-connection";
  } catch (err: unknown) {
    if (isAbortError(err) || opts.signal.aborted) {
      return "no-connection";
    }
    logger.debug(
      `SSE error: ${err instanceof Error ? err.message : String(err)}`,
    );
    if (opts.streamUrl && !conn.wasConnected && isConnectionRefused(err)) {
      return "session-gone";
    }
    // If we got a 200 response before the error, the connection existed
    // and is worth retrying. Otherwise, the server is unreachable.
    return conn.wasConnected ? "connected-then-lost" : "no-connection";
  }
}

/** Options for a single SSE connection attempt. */
type ConsumeSSEOnceOptions = {
  url: string;
  streamUrl?: string | undefined;
  activeFilters: ReadonlySet<FilterValue>;
  signal: AbortSignal;
  quiet: boolean;
  useJson: boolean;
  onRecord: ConsumeSSEOptions["onRecord"];
  showAttributes: boolean;
  /** The replays this tail has printed, kept across reconnects. */
  replays: ReplayTracker;
  onEnvelope: ConsumeSSEOptions["onEnvelope"];
  onProcessCommand: ConsumeSSEOptions["onProcessCommand"];
  lastEventId: string | undefined;
  onId: (id: string) => void;
  /** Called when the receiver rejects an envelope as too large. */
  onOversized: () => void;
  /** Called when the HTTP response is received (200 OK with body). */
  onConnected?: () => void;
};

/**
 * Single SSE connection attempt. Returns `true` if a connection was
 * established (received a 200 response), `false` if it never connected,
 * `"retained"` when the session closes after replay, and `"session-gone"`
 * when a daemon session stream answers 404. Quiet tails still parse
 * lifecycle metadata so closing capture terminates them without reconnecting.
 */
async function consumeSSEOnce(
  opts: ConsumeSSEOnceOptions,
): Promise<boolean | "retained" | "session-gone"> {
  const {
    url,
    activeFilters,
    signal,
    quiet,
    useJson,
    onRecord,
    showAttributes,
    replays,
    onEnvelope,
    onProcessCommand,
    lastEventId,
    onId,
    onOversized,
    onConnected,
  } = opts;
  const headers: Record<string, string> = { Accept: "text/event-stream" };
  if (lastEventId) {
    headers["Last-Event-ID"] = lastEventId;
  }
  const res = await fetch(opts.streamUrl ?? `${url}/stream`, {
    headers,
    signal,
  });
  if (!res.ok) {
    if (opts.streamUrl && res.status === 404) {
      logger.debug("The Local session stream returned HTTP 404");
      return "session-gone";
    }
    logger.warn(`SSE stream returned HTTP ${res.status}`);
    return false;
  }
  if (!res.body) {
    logger.debug("SSE stream returned 200 with no body");
    return false;
  }
  // Signal that we have a live connection — the caller uses this to
  // decide whether mid-stream errors are worth retrying.
  onConnected?.();

  const decoder = new TextDecoder();
  const state: SSEParserState = { eventType: "", dataLines: [], id: "" };
  let retained = false as boolean;
  const onEvent = (type: string, data: string, id: string) => {
    if (id) {
      onId(id);
    }
    if (type === LOCAL_SESSION_EVENT) {
      try {
        const event: unknown = JSON.parse(data);
        if (
          typeof event === "object" &&
          event !== null &&
          "state" in event &&
          event.state === "retained" &&
          !("action" in event && event.action === "reset")
        )
          retained = true;
      } catch {
        logger.debug("Ignoring invalid Local session lifecycle event.");
      }
    } else if (type === LOCAL_OVERSIZED_EVENT) {
      onOversized();
    } else if (type === LOCAL_PROCESS_COMMAND_EVENT) {
      notifyProcessCommand(data, onProcessCommand);
    } else if (type === SENTRY_CONTENT_TYPE) {
      if (onEnvelope) {
        notifyEnvelope(data, onEnvelope);
      }
      if (!quiet) {
        processSSEEvent(
          data,
          activeFilters,
          { useJson, onRecord },
          showAttributes,
          replays,
        );
      }
    }
  };

  let partial = "";
  for await (const chunk of res.body) {
    const text =
      partial + decoder.decode(chunk as Uint8Array, { stream: true });
    const lines = text.split("\n");
    partial = lines.pop() ?? "";
    for (const rawLine of lines) {
      feedSSELine(rawLine.replace(CR_RE, ""), state, onEvent);
      if (retained) return "retained";
    }
  }
  if (partial) {
    feedSSELine(partial.replace(CR_RE, ""), state, onEvent);
  }
  return retained ? "retained" : true;
}

/** Hand a daemon command to `onProcessCommand`; skip one this CLI can't read. */
function notifyProcessCommand(
  data: string,
  onProcessCommand: ConsumeSSEOptions["onProcessCommand"],
): void {
  let command: unknown;
  try {
    command = JSON.parse(data);
  } catch {
    logger.debug("Skipping a Local process command that is not JSON");
    return;
  }
  if (
    typeof command === "object" &&
    command !== null &&
    "action" in command &&
    command.action === "restart" &&
    "name" in command &&
    typeof command.name === "string"
  ) {
    onProcessCommand?.({ action: "restart", name: command.name });
  }
}

/** Hand a decoded SSE envelope to `onEnvelope`; skip one that isn't JSON. */
function notifyEnvelope(
  data: string,
  onEnvelope: (envelope: TraceLinkEnvelope) => void,
): void {
  let envelope: unknown;
  try {
    envelope = JSON.parse(data);
  } catch {
    logger.debug("Skipping an SSE envelope that is not JSON");
    return;
  }
  if (Array.isArray(envelope) && Array.isArray(envelope[1])) {
    onEnvelope(envelope as unknown as TraceLinkEnvelope);
  }
}

/** Parse and format a single SSE data payload from upstream. */
function processSSEEvent(
  data: string,
  activeFilters: ReadonlySet<FilterValue>,
  output: JsonOutput,
  showAttributes: boolean,
  replays: ReplayTracker,
): void {
  const { useJson } = output;
  try {
    const envelope = JSON.parse(data) as [
      Record<string, unknown>,
      [{ type?: string }, unknown][],
    ];
    const [header, items] = envelope;
    if (!tailShowsEnvelope(header, useJson)) {
      return;
    }
    for (const [itemHeader, itemPayload] of items) {
      const payload = itemPayload as Record<string, unknown>;
      if (!isItemIncluded(itemHeader.type, activeFilters, payload)) {
        continue;
      }
      const lines = useJson
        ? formatItemJson(
            itemHeader.type,
            payload,
            header,
            showAttributes,
            itemHeader,
          )
        : formatItem(
            itemHeader.type,
            payload,
            header,
            itemHeader.type ?? "envelope",
            { showAttributes, replays },
          );
      for (const line of lines) {
        writeTailLine(line, output);
      }
    }
  } catch (err) {
    logger.debug(
      `Failed to parse SSE event: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Whether a tail writes JSON records, and where it sends them. */
export type JsonOutput = {
  readonly useJson: boolean;
  /** Takes each JSON record, for the command to yield. */
  readonly onRecord?: ((record: LocalObservation) => void) | undefined;
};

/**
 * Write a human tail line to stderr, or hand a JSON record to `onRecord`.
 * The JSON formatters serialize and sanitize each record, so parsing the
 * line back gives exactly the versioned record `-F json` always wrote.
 */
export function writeTailLine(
  line: string,
  { useJson, onRecord }: JsonOutput,
): void {
  if (useJson) {
    onRecord?.(JSON.parse(line) as LocalObservation);
  } else {
    printLine(line);
  }
}

/**
 * The output of a local tail: `--json`, `--fields`, and the record fields in
 * `--help`. Only JSON records are yielded; the human tail writes its lines
 * to stderr as envelopes arrive, so `human` never runs.
 */
export const LOCAL_TAIL_OUTPUT = {
  human: (_record: LocalObservation) => "",
  schema: LocalObservationSchema,
};

/**
 * `--format`, hidden: `-F json` streamed NDJSON before `--json` did. Scripts
 * still pass it, and so does the Spotlight forwarder, which also runs older
 * `sentry` versions that have no `--json` here.
 */
export const LOCAL_FORMAT_FLAG = {
  kind: "parsed",
  parse: choiceParser(FORMAT_VALUES, parseFormat),
  brief: "Output format: human (default) or json (same as --json)",
  default: "human",
  hidden: true,
} as const;

export const serverCommand = buildCommand({
  docs: {
    brief: "Start the local dev server and tail events",
    fullDescription:
      "Start a local development server that captures envelopes from\n" +
      "Sentry SDKs in your dev stack and tails them to the terminal.\n\n" +
      "If a server is already listening on the port, the command connects\n" +
      "as an SSE consumer and tails events from it. Otherwise it starts\n" +
      "its own server. Use --open to launch the Sentry Local UI.\n\n" +
      "A bare `sentry local` runs the project's dev command instead, as\n" +
      "`sentry local run` does, when it detects one. --quiet and --otlp\n" +
      "always serve.\n\n" +
      "Use --json to stream versioned JSON records to stdout for scripts\n" +
      "and agents: one per line when piped, pretty-printed on a terminal.\n\n" +
      "Press Ctrl-C to stop.",
    examples: [
      {
        description: "Start the server and tail events",
        run: "local serve",
      },
      { description: "Use a custom port", run: "local serve --port 9000" },
      {
        description:
          "Receive into a daemon session that outlives this terminal",
        run: "local serve --session worker",
      },
      {
        description: "Only show errors and logs (filter out transactions)",
        run: "local serve -f error -f log",
      },
      {
        description: "Only show AI/agent spans",
        run: "local serve -f ai",
      },
      {
        description: "Suppress per-envelope tail output",
        run: "local serve --quiet",
      },
      {
        description: "Stream JSON records for scripts and agents",
        run: "local serve --json",
      },
      {
        description: "Let a browser app on a custom dev origin send events",
        run: "local serve -A https://myapp.local",
      },
      {
        description:
          "Also receive OpenTelemetry on port 4318, where exporters send by default",
        run: "local serve --otlp",
      },
      {
        description: "Start the server and open the Sentry Local UI",
        run: "local serve --open",
      },
    ],
  },
  output: LOCAL_TAIL_OUTPUT,
  parameters: {
    flags: {
      port: {
        kind: "parsed",
        parse: textParser(parsePort),
        brief: `Port to listen on (default: ${DEFAULT_PORT})`,
        optional: true,
      },
      host: {
        kind: "parsed",
        parse: parseBindHost,
        brief: "Hostname to bind to",
        default: "localhost",
      },
      quiet: {
        kind: "boolean",
        brief: "Suppress per-envelope tail output",
        default: false,
      },
      filter: {
        kind: "parsed",
        parse: choiceParser(FILTER_VALUES, parseFilter),
        brief:
          "Only show items of this type (repeatable: error, transaction, log, ai)",
        variadic: true,
        optional: true,
      },
      format: LOCAL_FORMAT_FLAG,
      attributes: {
        kind: "boolean",
        brief:
          "Also show SDK attributes, under each transaction, span and log or in JSON",
        default: false,
      },
      open: {
        kind: "boolean",
        brief: "Open Sentry Local UI in the browser",
        default: false,
      },
      "max-envelopes": OPTIONAL_MAX_ENVELOPES_FLAG,
      "allowed-origin": ALLOWED_ORIGIN_FLAG,
      otlp: {
        kind: "boolean",
        brief:
          "Also take OTLP/HTTP traces and logs on port 4318, the default of OpenTelemetry exporters",
        default: false,
      },
      session: {
        kind: "parsed",
        parse: parseText,
        brief: "Create a daemon-owned telemetry session with this label",
        optional: true,
      },
    },
    aliases: {
      p: "port",
      H: "host",
      q: "quiet",
      f: "filter",
      F: "format",
      a: "attributes",
      o: "open",
      A: "allowed-origin",
    },
  },
  auth: false,
  // A receiver sends nothing to Sentry, so a `.sentryclirc` URL is never used.
  skipRcUrlCheck: true,
  streams: true,
  async *func(this: SentryContext, flags: LocalFlags) {
    if (await runsDetectedCommand(this, flags)) {
      return;
    }
    // `-F json` is the hidden spelling of `--json` from before it existed.
    if (flags.format === "json") {
      flags.json = true;
    }
    const useJson = flags.json;
    const records = createRecordStream<LocalObservation>();
    validateOpenHost(flags.open, flags.host);
    validateSessionHost(flags.session, flags.host);
    validateAllowedOriginsScope(flags["allowed-origin"], flags.session);
    if (flags.otlp && flags.session !== undefined) {
      throw new ValidationError(
        "--otlp cannot be used with --session. Port 4318 feeds the server this command starts, not a daemon session.",
        "otlp",
      );
    }
    const activeFilters = new Set(flags.filter);
    const port = flags.port ?? DEFAULT_PORT;
    const url = formatLocalServerUrl(flags.host, port);

    if (flags.session) {
      const {
        createLocalDaemonSession,
        leasedStreamUrl,
        releaseLocalDaemonSession,
        warnMaxEnvelopesIgnoredOnJoin,
      } = await import("./daemon.js");
      // Like `local run --session`, join the open session with this name and
      // hold a lease, so serve never closes a session a run still uses.
      const session = await createLocalDaemonSession({
        maxEnvelopes: flags["max-envelopes"],
        cwd: this.cwd,
        host: flags.host,
        label: flags.session || basename(this.cwd),
        port: flags.port,
        reuse: true,
      });
      logger.info(
        session.reused
          ? `Joining open session ${bold(session.label)}`
          : "Sentry Local telemetry session",
      );
      warnMaxEnvelopesIgnoredOnJoin(session, flags["max-envelopes"]);
      printLocalViewerHint(session.streamUrl, useJson);
      logger.info(`  Session: ${bold(session.id)} (${session.label})`);
      logger.info("Press Ctrl-C to stop.");
      await openLocalUiIfRequested(flags.open, session.streamUrl);

      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      try {
        yield* records.until(
          consumeSSE({
            activeFilters,
            quiet: flags.quiet,
            showAttributes: flags.attributes,
            signal: controller.signal,
            streamUrl: leasedStreamUrl(session),
            url: new URL(session.streamUrl).origin,
            useJson,
            onRecord: records.push,
          }),
        );
      } finally {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        await releaseLocalDaemonSession(session);
      }
      return;
    }

    if (await isServerRunning(url)) {
      if (flags.otlp) {
        throw new ValidationError(
          `A server is already running at ${url}, and --otlp only works with one this command starts. Stop that server, or pass --port to start another.`,
          "otlp",
        );
      }
      await configureExistingRetention(url, flags["max-envelopes"]);
      logger.info(`Connected to existing server at ${bold(url)}`);
      warnAllowedOriginsIgnored(flags["allowed-origin"], url);
      printLocalViewerHint(url, useJson);
      await openLocalUiIfRequested(flags.open, url);
      if (activeFilters.size > 0) {
        logger.info(`Filtering: ${[...activeFilters].join(", ")}`);
      }
      logger.info("Press Ctrl-C to stop.");

      const ac = new AbortController();
      const stop = () => ac.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);

      try {
        yield* records.until(
          consumeSSE({
            url,
            activeFilters,
            signal: ac.signal,
            quiet: flags.quiet,
            useJson,
            onRecord: records.push,
            showAttributes: flags.attributes,
          }),
        );
      } catch (err: unknown) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          throw err;
        }
      } finally {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
      }
      logger.log("Disconnected.");
      return;
    }

    const retention = createLocalRetentionBuffer(flags["max-envelopes"]);
    const buffer = retention.buffer;

    if (!flags.quiet) {
      const replays = createReplayTracker();
      buffer.subscribe((container) => {
        try {
          if (!tailShowsContainer(container, useJson)) {
            return;
          }
          const lines = useJson
            ? formatEnvelopeLinesJson(
                container,
                activeFilters,
                flags.attributes,
              )
            : formatEnvelopeLines(
                container,
                activeFilters,
                flags.attributes,
                replays,
              );
          for (const line of lines) {
            writeTailLine(line, { useJson, onRecord: records.push });
          }
        } catch (err) {
          logger.debug(
            `Failed to format envelope: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      });
    }

    const app = buildApp(buffer, {
      uiActions: isLoopbackHost(flags.host),
      retention,
      allowedOrigins: flags["allowed-origin"],
    });

    const { server, port: boundPort } = await tryListen(app, port, flags.host);
    let otlpUrl: string | undefined;
    if (flags.otlp) {
      const { listenOtlpPort } = await import("./otlp-port.js");
      try {
        otlpUrl = await listenOtlpPort(app, server, flags.host);
      } catch (error) {
        server.close();
        throw error;
      }
    }

    const listenUrl = formatLocalServerUrl(flags.host, boundPort);
    logger.info("Sentry Local Dev Server");
    printLocalViewerHint(listenUrl, useJson);
    logger.info(`  Ingest: ${bold(`${listenUrl}/stream`)}`);
    logger.info(`  Events: ${bold(`${listenUrl}/stream`)} (SSE)`);
    if (otlpUrl) {
      logger.info(`  OTLP:   ${bold(otlpUrl)} (HTTP)`);
    }
    logger.info("");
    logger.info(
      `  Set ${bold("SENTRY_SPOTLIGHT")}=${listenUrl}/stream in your app`,
    );
    logger.info(
      `  Or run: ${bold(sentry`local run -p ${boundPort} -- <your-command>`)}`,
    );
    if (activeFilters.size > 0) {
      logger.info(`  Filtering: ${[...activeFilters].join(", ")}`);
    }
    if (flags["allowed-origin"]?.length) {
      logger.info(`  Allowed origins: ${flags["allowed-origin"].join(", ")}`);
    }
    if (useJson) {
      logger.info("  Output: JSON");
    }
    logger.info("");
    logger.info("Press Ctrl-C to stop.");

    await openLocalUiIfRequested(flags.open, listenUrl);

    yield* records.until(waitForShutdown(server));
    logger.log("Server stopped.");
  },
});
