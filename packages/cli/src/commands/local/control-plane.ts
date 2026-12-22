/**
 * HTTP control surface for the singleton Sentry Local daemon.
 *
 * The daemon owns all session metadata and telemetry buffers. CLI processes use
 * its bearer-protected API under `/_local/v1`. Each session has one URL,
 * `/stream/<id>`: SDKs POST envelopes to it and viewers GET its event stream.
 * OpenTelemetry exporters take it as their OTLP endpoint and post to
 * `/stream/<id>/v1/traces` and `/v1/logs` under it. Session URLs need no key: the daemon answers only loopback requests, and
 * browser origins are limited.
 */

import { Buffer } from "node:buffer";
import {
  drainReceiver,
  ingestReceiverEnvelope,
  ingestResponse,
  onOversizedEnvelope,
  readReceiverBody,
  receiverEnvelopeId,
  receiverEnvelopeReceivedAt,
  reportIngestStatus,
  trackReceiverRequest,
  type ReceiverEnvelope,
} from "./receiver-ingest.js";
import { type Context, Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { stringifyUnknown } from "../../lib/errors.js";
import { SENTRY_CONTENT_TYPE } from "../../lib/formatters/local.js";
import { formatLocalServerUrl, getLocalUiConnectionUrl } from "./ui.js";
import {
  AMBIGUOUS_EVENT_CODE,
  envelopeLookupId,
  matchEventIds,
  replaySegmentNumber,
} from "./event-lookup.js";
import { summarizeEnvelope } from "./event-summary.js";
import type { ParsedReceiverEnvelope } from "./envelope.js";
import { AMBIGUOUS_TRACE_CODE, findTrace, listTraces } from "./trace-tree.js";
import { listLogs } from "./log-list.js";
import {
  isLoopbackAddressed,
  isLoopbackHost,
  LOOPBACK_ORIGIN_RE,
  normalizeLocalHostname,
} from "./loopback.js";
import { mountLocalSentryApi, sessionStoreSource } from "./sentry-api.js";
import {
  APP_PATHS_HEADER,
  buildSSEHandler,
  MAX_BODY_BYTES,
  spotlightEnvelopeId,
} from "./server.js";
import { logger } from "../../lib/logger.js";
import type {
  LocalProcess,
  LocalEnvelopeListSchema,
  LocalEnvelopeSchema,
  LocalEventSchema,
  LocalEventSummarySchema,
  LocalTraceListSchema,
  LocalTraceViewSchema,
} from "../../output-schemas/local.js";
import type { InferOutput } from "valibot";
import {
  AMBIGUOUS_SESSION_CODE,
  createLocalSessionStore,
  type LocalSession,
  type LocalSessionChoice,
  type LocalSessionStore,
  SESSION_CHOICE_HEADER,
  SESSION_CHOICE_LIMIT,
} from "./session-store.js";

import {
  isHostedUiOrigin,
  LOCAL_OVERSIZED_EVENT,
  LOCAL_PROCESS_COMMAND_EVENT,
  LOCAL_SESSION_EVENT,
  LOCAL_SESSIONS_EVENT,
  type LocalSessionEvent,
} from "./viewer-protocol.js";
import { LOCAL_RETENTION_EVENT } from "./retention-limits.js";
import {
  RetentionLimitError,
  validateMaxEnvelopes,
} from "./retention-buffer.js";

export const CONTROL_PLANE_PREFIX = "/_local/v1";
/** A session's URL: SDKs POST envelopes to it, viewers GET its stream. */
const SESSION_PATH = "/stream/:id";
const sessionPath = (id: string) => `/stream/${id}`;
/**
 * What SDKs add to their URL. PHP's Spotlight transport adds `/stream`, and Go, Rust, PHP, and Ruby build
 * `<path>/api/<project>/envelope/` from a DSN under it.
 */
const INGEST_SUFFIXES = [
  "/stream",
  "/api/:projectId/envelope",
  "/api/:projectId/envelope/",
];
/**
 * Each process of a run sends to its own path under the session, so
 * the list commands can tell which one sent what.
 */
const PROCESS_PATH = `${SESSION_PATH}/process/:process`;
/** The URLs an app can get: the session's or a process's, or its own in one. */
const SESSION_APP_URLS = [SESSION_PATH, PROCESS_PATH].flatMap((path) => [
  path,
  `${path}/app/:app`,
]);
/** Paths that only take ingest, unlike the session URL, which viewers read. */
const SESSION_INGEST_PATHS = SESSION_APP_URLS.flatMap((path) => [
  path,
  ...INGEST_SUFFIXES.map((suffix) => `${path}${suffix}`),
]).filter((path) => path !== SESSION_PATH);
/**
 * OTLP/HTTP paths under each of those URLs, which exporters build
 * by appending `/v1/<signal>` to `OTEL_EXPORTER_OTLP_ENDPOINT`. Relay also
 * takes them with a trailing slash.
 */
const SESSION_OTLP_PATHS = SESSION_APP_URLS.flatMap((path) =>
  (["traces", "logs"] as const).flatMap((signal) =>
    [`/v1/${signal}`, `/v1/${signal}/`].map(
      (suffix) => [`${path}${suffix}`, signal] as const,
    ),
  ),
);
const SESSION_UI_ACTIONS = new Set(["reset", "close", "retention"]);

/**
 * Host and port for a session DSN. SDKs without Spotlight support (Go, Rust)
 * resolve `localhost` on their own and can pick the other IP family than the
 * daemon bound, so the DSN names the address the request arrived on. Requests
 * that carry no socket (tests) fall back to 127.0.0.1 for `localhost`.
 */
function dsnAuthority(c: Context, host: string, port: number): string {
  const env: unknown = c.env;
  const local =
    typeof env === "object" && env !== null && "incoming" in env
      ? (env as { incoming?: { socket?: { localAddress?: unknown } } }).incoming
          ?.socket?.localAddress
      : undefined;
  const address =
    typeof local === "string" && isLoopbackHost(local)
      ? local
      : normalizeLocalHostname(host) === "localhost"
        ? "127.0.0.1"
        : host;
  return new URL(formatLocalServerUrl(address, port)).host;
}

/** Authenticated HTTP application and its in-memory session registry. */
export type LocalControlPlane = {
  readonly app: Hono;
  readonly sessionStore: LocalSessionStore;
};

/** Listener identity, control capability, and optional lifecycle hooks. */
export type CreateLocalControlPlaneOptions = {
  readonly controlToken: string;
  readonly host?: string;
  readonly onStop?: () => void;
  readonly port?: number;
  readonly sessionStore?: LocalSessionStore;
};

function hasControlCapability(request: Request, controlToken: string): boolean {
  return request.headers.get("authorization") === `Bearer ${controlToken}`;
}

function isLoopbackBrowserRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  return origin === null || LOOPBACK_ORIGIN_RE.test(origin);
}

/**
 * The segment number of a replay envelope. Replay SDKs send every segment of
 * a replay with the replay ID as the envelope `event_id`, so the segment is
 * what tells them apart.
 */
function replaySegmentId(items: unknown[]): number | undefined {
  for (const item of items) {
    if (!Array.isArray(item)) {
      continue;
    }
    const [itemHeader, payload] = item as [unknown, unknown];
    const segmentId = replaySegmentNumber(
      typeof payload === "object" && payload !== null
        ? (payload as Record<string, unknown>)["segment_id"]
        : undefined,
    );
    if (
      typeof itemHeader === "object" &&
      itemHeader !== null &&
      (itemHeader as Record<string, unknown>)["type"] === "replay_event" &&
      segmentId !== undefined
    ) {
      return segmentId;
    }
  }
  return undefined;
}

/**
 * Identity of a retained envelope. `eventId` is the Sentry event ID, or
 * `<replay_id>:<segment_id>` for a replay segment, or the envelope ID when
 * the envelope has no event ID.
 */
function eventSummary(parsed: {
  envelope: [Record<string, unknown>, unknown[]];
}): { envelopeId: string; eventId: string; itemTypes: string[] } {
  const [header, items] = parsed.envelope;
  const envelopeId = spotlightEnvelopeId(header);
  const eventId = envelopeLookupId(
    header,
    items.flatMap((item) =>
      Array.isArray(item) ? [{ header: item[0], payload: () => item[1] }] : [],
    ),
  );
  const segmentId = replaySegmentId(items);
  return {
    envelopeId,
    eventId:
      eventId === undefined
        ? envelopeId
        : segmentId === undefined
          ? eventId
          : `${eventId}:${segmentId}`,
    itemTypes: items.map((item) =>
      Array.isArray(item) && typeof item[0] === "object" && item[0]
        ? stringifyUnknown((item[0] as { type?: unknown }).type ?? "unknown")
        : "unknown",
    ),
  };
}

/**
 * List and view entry for a retained envelope: its identity plus a decoded
 * summary and the time the receiver accepted it.
 */
function describeEvent(
  container: ReceiverEnvelope,
  parsed: ParsedReceiverEnvelope,
): InferOutput<typeof LocalEventSummarySchema> {
  const receivedAt = receiverEnvelopeReceivedAt(container);
  return {
    ...eventSummary(parsed),
    ...summarizeEnvelope(parsed),
    ...(parsed.process && { process: parsed.process }),
    ...(receivedAt === undefined
      ? {}
      : { receivedAt: new Date(receivedAt).toISOString() }),
  };
}

/** Create the in-process HTTP application hosted by the detached Local daemon. */
export function createLocalControlPlane({
  controlToken,
  host = "localhost",
  onStop,
  port = 8969,
  sessionStore = createLocalSessionStore(),
}: CreateLocalControlPlaneOptions): LocalControlPlane {
  const app = new Hono();
  const baseUrl = formatLocalServerUrl(host, port);
  /**
   * Resolve the route's session ID or name once per request, so a session
   * created or closed mid-request cannot switch the target. A name that
   * several open sessions share reads from the newest, which control clients
   * see in {@link SESSION_CHOICE_HEADER}. A `write` refuses it with a 409 that
   * lists them, so close, reset, and retention never act on a guess.
   */
  const routeSessionId = (
    c: Context,
    access: "read" | "write" = "read",
  ): string | undefined => {
    const reference = c.req.param("id") ?? "";
    sessionStore.pruneExpired();
    let choice: LocalSessionChoice;
    try {
      choice = sessionStore.choose(reference);
    } catch (error) {
      logger.debug("Local session was not found", error);
      return undefined;
    }
    const { session, others } = choice;
    if (others.length === 0) return session.id;
    // Only control clients see sibling IDs; stream, ingest, and UI requests don't.
    const control = hasControlCapability(c.req.raw, controlToken);
    if (access === "write") {
      const sessions = [session, ...others];
      throw new HTTPException(409, {
        res: Response.json(
          {
            error: `Local session name "${reference}" is ambiguous; use its session ID.`,
            code: AMBIGUOUS_SESSION_CODE,
            reference,
            ...(control && {
              sessionIds: sessions.map(({ id }) => id),
              sessions: sessions.map(({ id, state, createdAt }) => ({
                id,
                state,
                createdAt,
              })),
            }),
          },
          { status: 409 },
        ),
      });
    }
    if (control)
      c.header(
        SESSION_CHOICE_HEADER,
        JSON.stringify({
          id: session.id,
          others: others
            .slice(0, SESSION_CHOICE_LIMIT)
            .map(({ id, createdAt }) => ({ id, createdAt })),
          ...(others.length > SESSION_CHOICE_LIMIT && {
            more: others.length - SESSION_CHOICE_LIMIT,
          }),
        }),
      );
    return session.id;
  };

  app.use("*", async (c, next) => {
    if (!isLoopbackAddressed(c.req.url, c.req.header("host")))
      return c.body(null, 403);
    await next();
    return;
  });

  app.get("/health", (c) => {
    c.header("X-Sentry-Local-Mode", "daemon");
    c.header(APP_PATHS_HEADER, "1");
    return c.text("OK");
  });

  // Same link as `daemon status`: the viewer lists the daemon's sessions.
  app.get("/", (c) => {
    const viewerUrl = getLocalUiConnectionUrl(c.req.url);
    return viewerUrl ? c.redirect(viewerUrl) : c.notFound();
  });

  app.use(`${CONTROL_PLANE_PREFIX}/*`, async (c, next) => {
    if (!hasControlCapability(c.req.raw, controlToken)) {
      return c.body(null, 401);
    }
    await next();
    return;
  });
  const loopbackCors = cors({
    allowHeaders: [
      "Content-Type",
      "Content-Encoding",
      "User-Agent",
      "Last-Event-ID",
    ],
    allowMethods: ["GET", "POST", "OPTIONS"],
    origin: (origin) => (LOOPBACK_ORIGIN_RE.test(origin) ? origin : null),
  });
  for (const path of [
    ...SESSION_INGEST_PATHS,
    ...SESSION_OTLP_PATHS.map(([otlpPath]) => otlpPath),
  ])
    app.use(path, async (c, next) => {
      if (!isLoopbackBrowserRequest(c.req.raw)) {
        return c.body(null, 403);
      }
      return await loopbackCors(c, next);
    });
  const hostedCors = cors({
    allowHeaders: ["Last-Event-ID"],
    allowMethods: ["GET", "OPTIONS"],
    origin: (origin) => (isHostedUiOrigin(origin) ? origin : null),
  });
  for (const path of [SESSION_PATH, "/stream"])
    app.use(path, async (c, next) => {
      if (c.req.path === "/stream") {
        if (
          (c.req.method !== "GET" && c.req.method !== "OPTIONS") ||
          (c.req.method === "OPTIONS" &&
            c.req.header("access-control-request-method") !== "GET")
        )
          return c.body(null, 403);
      }
      const origin = c.req.header("origin") ?? "";
      // Session URLs carry no key, so other sites must not even open them.
      if (!isLoopbackBrowserRequest(c.req.raw) && !isHostedUiOrigin(origin))
        return c.body(null, 403);
      const isWrite =
        c.req.method === "POST" ||
        (c.req.method === "OPTIONS" &&
          c.req.header("access-control-request-method") !== "GET");
      if (isWrite && !isLoopbackBrowserRequest(c.req.raw)) {
        return c.body(null, 403);
      }
      if (!isHostedUiOrigin(origin)) {
        return await loopbackCors(c, next);
      }
      if (c.req.method === "OPTIONS") {
        if (c.req.header("access-control-request-method") !== "GET") {
          return c.body(null, 403);
        }
        c.header("Access-Control-Allow-Origin", origin);
        c.header("Access-Control-Allow-Methods", "GET, OPTIONS");
        c.header("Access-Control-Allow-Headers", "Last-Event-ID");
        if (c.req.header("access-control-request-private-network") === "true") {
          c.header("Access-Control-Allow-Private-Network", "true");
        }
        c.header(
          "Vary",
          "Origin, Access-Control-Request-Headers, Access-Control-Request-Private-Network",
        );
        return c.body(null, 204);
      }
      if (c.req.method !== "GET") {
        return c.body(null, 403);
      }
      return await hostedCors(c, next);
    });
  const sessionUiCors = cors({
    allowMethods: ["POST", "OPTIONS"],
    allowHeaders: ["Content-Type"],
    origin: (origin) =>
      LOOPBACK_ORIGIN_RE.test(origin) || isHostedUiOrigin(origin)
        ? origin
        : null,
  });
  app.use(`${SESSION_PATH}/ui/*`, async (c, next) => {
    const hostedRetention =
      c.req.path.endsWith("/ui/retention") &&
      isHostedUiOrigin(c.req.header("origin"));
    if (!isLoopbackBrowserRequest(c.req.raw) && !hostedRetention)
      return c.body(null, 403);
    if (hostedRetention && c.req.method === "OPTIONS") {
      if (c.req.header("access-control-request-method") !== "POST")
        return c.body(null, 403);
      if (c.req.header("access-control-request-private-network") === "true") {
        c.header("Access-Control-Allow-Private-Network", "true");
        c.header("Vary", "Access-Control-Request-Private-Network");
      }
    }
    return await sessionUiCors(c, next);
  });

  // The daemon-wide entry point streams the session list: once on connect,
  // then on every change. Browser origins remain restricted, and session
  // streams never send it.
  app.get("/stream", (c) => {
    // Stay on the exact loopback origin the viewer chose (localhost/127.0.0.1/::1).
    const viewerBaseUrl = new URL(c.req.url).origin;
    const sessionsMessage = (sessions: readonly LocalSession[]) => ({
      event: LOCAL_SESSIONS_EVENT,
      data: JSON.stringify({
        sessions: sessions.map(
          ({ id, label, cwd, state, createdAt, expiresAt }) => ({
            id,
            label,
            cwd,
            state,
            createdAt,
            expiresAt,
            streamUrl: `${viewerBaseUrl}${sessionPath(id)}`,
          }),
        ),
      }),
    });
    const response = streamSSE(c, async (stream) => {
      let pending = Promise.resolve();
      const send = (sessions: readonly LocalSession[]) => {
        pending = pending
          .then(() => stream.writeSSE(sessionsMessage(sessions)))
          .catch((error) => logger.debug("Local session list closed", error));
      };
      const unwatch = sessionStore.watch(send);
      sessionStore.pruneExpired();
      send(sessionStore.list());
      await new Promise<void>((resolve) => stream.onAbort(resolve));
      unwatch();
    });
    c.header("Cache-Control", "no-store");
    response.headers.set("Cache-Control", "no-store");
    return response;
  });

  app.get(`${CONTROL_PLANE_PREFIX}/sessions`, (c) => {
    sessionStore.pruneExpired();
    return c.json({ sessions: sessionStore.list() });
  });

  /** A session with the URLs and DSN that SDKs and viewers connect to. */
  const sessionWithUrls = (c: Context, session: LocalSession) => {
    const path = sessionPath(session.id);
    return {
      ...session,
      // One URL takes envelopes and serves the stream; both fields stay for
      // clients that read either.
      ingestUrl: `${baseUrl}${path}`,
      streamUrl: `${baseUrl}${path}`,
      dsn: `http://key@${dsnAuthority(c, host, port)}${path}/0`,
    };
  };

  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id`, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    return c.json({
      ...sessionWithUrls(c, sessionStore.resolve(id)),
      processes: sessionStore.listProcesses(id),
    });
  });

  app.post(`${CONTROL_PLANE_PREFIX}/sessions`, async (c) => {
    const input = await c.req.json<unknown>().catch((error: unknown) => {
      logger.debug("Invalid Local session request body", error);
      return;
    });
    if (
      typeof input !== "object" ||
      input === null ||
      Array.isArray(input) ||
      typeof (input as { label?: unknown }).label !== "string" ||
      typeof (input as { cwd?: unknown }).cwd !== "string" ||
      ("clientId" in input &&
        typeof (input as { clientId?: unknown }).clientId !== "string") ||
      ("reuse" in input &&
        typeof (input as { reuse?: unknown }).reuse !== "boolean")
    ) {
      return c.json({ error: "label and cwd are required." }, 400);
    }
    const { clientId, label, cwd, maxEnvelopes, reuse } = input as {
      clientId?: string;
      label: string;
      cwd: string;
      maxEnvelopes?: number;
      reuse?: boolean;
    };
    if (maxEnvelopes !== undefined) {
      try {
        validateMaxEnvelopes(maxEnvelopes);
      } catch (error) {
        if (error instanceof RetentionLimitError)
          return c.json({ error: error.message }, error.status);
        throw error;
      }
    }
    sessionStore.pruneExpired();
    // A run joins the open session with its name, so concurrent runs share
    // one session instead of creating look-alikes; it releases on exit.
    if (reuse) {
      const lease = sessionStore.acquire({ label, cwd, maxEnvelopes });
      return c.json(
        {
          ...sessionWithUrls(c, lease.session),
          reused: lease.reused,
          leaseId: lease.leaseId,
          processUrls: true,
        },
        lease.reused ? 200 : 201,
      );
    }
    const session = sessionStore.create({ clientId, label, cwd, maxEnvelopes });
    return c.json(sessionWithUrls(c, session), 201);
  });

  const ingest = async (c: Context) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }

    const isClosed = () => sessionStore.resolve(id).state === "retained";
    const closed = () =>
      c.json(
        { error: "Session is closed; create a new session to capture events." },
        410,
      );
    if (isClosed()) return closed();
    const buffer = sessionStore.getBuffer(id);
    const browserBeacon =
      c.req.query("sentry_client")?.startsWith("sentry.javascript.browser") &&
      c.req.header("origin");
    // Close can occur while the body is being read or decoded. Tracking the
    // request lets close drain it, so a 413 reaches readers before the closing
    // frame. Retention still stops at the close.
    const outcome = await trackReceiverRequest(buffer, async () => {
      const body = await readReceiverBody(c.req.raw, MAX_BODY_BYTES);
      const result =
        typeof body === "number"
          ? body
          : await ingestReceiverEnvelope(buffer, {
              body,
              contentType: browserBeacon
                ? SENTRY_CONTENT_TYPE
                : (c.req.header("content-type") ?? ""),
              encoding: c.req.header("content-encoding"),
              dropDsnHeader: true,
              receiverUrl: c.req.url,
              userAgent: c.req.header("user-agent"),
              process: c.req.param("process"),
              sender: c.req.param("app"),
              // Bodies that arrived before close are kept, even if close
              // lands while they wait in the queue or decode.
              closed: isClosed(),
            });
      reportIngestStatus(buffer, result);
      return result;
    });
    if (outcome === 410) return closed();
    if (typeof outcome === "object" && outcome.status === 200)
      sessionStore.recordActivity(id);
    return ingestResponse(c, outcome);
  };
  for (const path of [SESSION_PATH, ...SESSION_INGEST_PATHS])
    app.post(path, ingest);

  for (const [path, signal] of SESSION_OTLP_PATHS)
    app.post(path, async (c) => {
      const id = routeSessionId(c);
      if (!id) return c.body(null, 404);
      const { ingestOtlp, otlpResponse } = await import("./otlp.js");
      const isClosed = () => sessionStore.resolve(id).state === "retained";
      const buffer = sessionStore.getBuffer(id);
      const outcome = await trackReceiverRequest(
        buffer,
        async () =>
          await ingestOtlp(buffer, signal, {
            body: await readReceiverBody(c.req.raw, MAX_BODY_BYTES),
            contentType: c.req.header("content-type"),
            encoding: c.req.header("content-encoding"),
            receiverUrl: c.req.url,
            userAgent: c.req.header("user-agent"),
            process: c.req.param("process"),
            sender: c.req.param("app"),
            closed: isClosed(),
          }),
      );
      if (outcome.status === 200) sessionStore.recordActivity(id);
      return otlpResponse(c, outcome);
    });

  app.get(SESSION_PATH, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    const buffer = sessionStore.getBuffer(id);
    // A run's tail names its lease. Once the run has had no tail for a short
    // grace, the lease ends, so a run that is killed or loses its terminal
    // cannot keep the session open, while a tail that reconnects keeps it.
    const requestedLease = c.req.query("lease");
    const leaseId =
      requestedLease !== undefined &&
      sessionStore.attachLease(id, requestedLease)
        ? requestedLease
        : undefined;
    return streamSSE(c, async (stream) => {
      const retention = sessionStore.getRetention(id);
      // Serialize metadata and envelopes so a close notification is the final
      // message, after every envelope accepted before capture stopped.
      let pending = Promise.resolve();
      const writer = {
        writeSSE(message: { id?: string; event?: string; data: string }) {
          const write = pending.then(() => stream.writeSSE(message));
          pending = write.catch((error) =>
            logger.debug("Local session stream closed", error),
          );
          return pending;
        },
      };
      const sendSession = (event: LocalSessionEvent) =>
        writer.writeSSE({
          event: LOCAL_SESSION_EVENT,
          data: JSON.stringify(event),
        });
      const sendSettings = (
        settings: ReturnType<typeof retention.getSettings>,
      ) => {
        void writer.writeSSE({
          event: LOCAL_RETENTION_EVENT,
          data: JSON.stringify(settings),
        });
      };
      const unsubscribeSettings =
        c.req.query("retention") === "1"
          ? retention.subscribeSettings(sendSettings)
          : () => {};
      if (c.req.query("retention") === "1")
        sendSettings(retention.getSettings());
      const readerId = buffer.subscribe(
        buildSSEHandler(writer, c.req.query("base64") !== undefined),
        c.req.header("Last-Event-ID"),
      );
      const unsubscribeOversized = onOversizedEnvelope(buffer, () => {
        void writer.writeSSE({ event: LOCAL_OVERSIZED_EVENT, data: "{}" });
      });
      const unsubscribeCommands =
        leaseId === undefined
          ? () => {}
          : sessionStore.onLeaseCommand(id, leaseId, (command) => {
              void writer.writeSSE({
                event: LOCAL_PROCESS_COMMAND_EVENT,
                data: JSON.stringify(command),
              });
            });
      let finish: () => void = () => {};
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const unsubscribeSession = sessionStore.subscribe(id, (event) => {
        if (event.state === "retained" && event.action !== "reset") {
          void drainReceiver(buffer)
            .then(async () => {
              buffer.stream(readerId);
              buffer.unsubscribe(readerId);
              await sendSession(event);
            })
            .finally(finish);
        } else {
          void sendSession(event);
        }
      });
      stream.onAbort(finish);
      try {
        const { state, expiresAt } = sessionStore.resolve(id);
        if (state === "retained") {
          await drainReceiver(buffer);
          buffer.stream(readerId);
          await sendSession({ state, expiresAt });
        } else {
          // Replay retained envelopes first, so the session event marks the
          // end of the replay on an open session too.
          buffer.stream(readerId);
          await sendSession({ state });
          await finished;
        }
        await pending;
      } finally {
        buffer.unsubscribe(readerId);
        unsubscribeSettings();
        unsubscribeOversized();
        unsubscribeCommands();
        unsubscribeSession();
        if (leaseId !== undefined) {
          sessionStore.detachLease(id, leaseId);
        }
      }
    });
  });

  const updateRetention = async (c: Context, id: string) => {
    const input: unknown = await c.req.json().catch(() => undefined);
    const value =
      typeof input === "object" && input !== null && "maxEnvelopes" in input
        ? input.maxEnvelopes
        : undefined;
    try {
      validateMaxEnvelopes(value);
      await sessionStore.setMaxEnvelopes(id, value);
      return c.json(sessionStore.getRetention(id).getSettings());
    } catch (error) {
      if (error instanceof RetentionLimitError)
        return c.json({ error: error.message }, error.status);
      throw error;
    }
  };
  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id/retention`, (c) => {
    const id = routeSessionId(c);
    return id
      ? c.json(sessionStore.getRetention(id).getSettings())
      : c.body(null, 404);
  });
  app.post(`${CONTROL_PLANE_PREFIX}/sessions/:id/retention`, async (c) => {
    const id = routeSessionId(c, "write");
    if (!id) {
      return c.body(null, 404);
    }
    return await updateRetention(c, id);
  });

  app.post(`${CONTROL_PLANE_PREFIX}/sessions/:id/reset`, (c) => {
    const id = routeSessionId(c, "write");
    if (!id) {
      return c.body(null, 404);
    }
    sessionStore.reset(id);
    return c.body(null, 204);
  });

  app.post(`${CONTROL_PLANE_PREFIX}/sessions/:id/release`, async (c) => {
    const id = routeSessionId(c, "write");
    if (!id) {
      return c.body(null, 404);
    }
    const input = await c.req.json<unknown>().catch(() => undefined);
    const { leaseId, discardIfEmpty } =
      typeof input === "object" && input !== null
        ? (input as { leaseId?: unknown; discardIfEmpty?: unknown })
        : {};
    if (typeof leaseId !== "string") {
      return c.json({ error: "leaseId is required." }, 400);
    }
    const session = sessionStore.release(id, leaseId);
    if (discardIfEmpty !== true || session.state !== "retained") {
      return c.json(session);
    }
    // An ingest admitted before the close may still be reading or decoding
    // its body, so the buffer can look empty for a moment. Let it land, then
    // remove the session only if it is still empty.
    await drainReceiver(sessionStore.getBuffer(id));
    if (sessionStore.discardIfEmpty(id)) {
      return c.body(null, 204);
    }
    try {
      return c.json(sessionStore.resolve(id));
    } catch (error) {
      // A concurrent release of the same session removed it while it drained.
      logger.debug("Local session was removed while it drained", error);
      return c.body(null, 204);
    }
  });

  // A run reports its processes after each start, exit, and restart. They
  // belong to its lease, so they go when the run does.
  app.post(`${CONTROL_PLANE_PREFIX}/sessions/:id/processes`, async (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    const input: unknown = await c.req.json().catch(() => undefined);
    const { leaseId, processes } =
      typeof input === "object" && input !== null
        ? (input as { leaseId?: unknown; processes?: unknown })
        : {};
    if (typeof leaseId !== "string" || !Array.isArray(processes)) {
      return c.json({ error: "leaseId and processes are required." }, 400);
    }
    if (!sessionStore.setProcesses(id, leaseId, processes as LocalProcess[])) {
      return c.json({ error: "The session holds no such lease." }, 409);
    }
    return c.body(null, 204);
  });

  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id/processes`, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    return c.json({ processes: sessionStore.listProcesses(id) });
  });

  app.post(
    `${CONTROL_PLANE_PREFIX}/sessions/:id/processes/:name/restart`,
    (c) => {
      const id = routeSessionId(c, "write");
      if (!id) {
        return c.body(null, 404);
      }
      const name = c.req.param("name");
      const result = sessionStore.restartProcess(id, name);
      switch (result.status) {
        case "sent":
          return c.json(result.process, 202);
        case "not-found":
          return c.json(
            { error: `No run in this session has a process named "${name}".` },
            404,
          );
        case "ambiguous":
          return c.json(
            {
              error: `Several runs in this session have a process named "${name}"; restart it from its run.`,
            },
            409,
          );
        default:
          return c.json(
            {
              error: `The run with process "${name}" is not connected to the daemon right now; try again.`,
            },
            409,
          );
      }
    },
  );

  app.post(`${CONTROL_PLANE_PREFIX}/sessions/:id/close`, (c) => {
    const id = routeSessionId(c, "write");
    if (!id) {
      return c.body(null, 404);
    }
    return c.json(sessionStore.close(id));
  });

  app.post(`${SESSION_PATH}/ui/:action`, async (c) => {
    if (!SESSION_UI_ACTIONS.has(c.req.param("action"))) {
      return c.body(null, 404);
    }
    const id = routeSessionId(c, "write");
    if (!id) {
      return c.body(null, 404);
    }
    if (c.req.param("action") === "retention")
      return await updateRetention(c, id);
    if (c.req.param("action") === "reset") {
      sessionStore.reset(id);
      return c.body(null, 204);
    }
    return c.json(sessionStore.close(id));
  });

  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id/envelopes`, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    const envelopes: InferOutput<typeof LocalEnvelopeListSchema>["envelopes"] =
      sessionStore
        .getBuffer(id)
        .read({ all: true })
        .map((container) => {
          const parsed = container.getParsedEnvelope();
          return {
            id: receiverEnvelopeId(container),
            contentType: container.getContentType(),
            itemTypes:
              parsed?.envelope[1]
                .map((item: unknown) =>
                  Array.isArray(item) && typeof item[0] === "object" && item[0]
                    ? stringifyUnknown(
                        (item[0] as { type?: unknown }).type ?? "unknown",
                      )
                    : "unknown",
                )
                .filter(Boolean) ?? [],
          };
        })
        .reverse();
    return c.json({ envelopes });
  });

  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id/events`, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    const events = sessionStore
      .getBuffer(id)
      .read({ all: true })
      .flatMap((container) => {
        const parsed = container.getParsedEnvelope();
        if (!parsed) {
          return [];
        }
        return [describeEvent(container, parsed)];
      })
      .reverse();
    return c.json({ events });
  });

  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id/events/:eventId`, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    const reference = c.req.param("eventId");
    const events = sessionStore
      .getBuffer(id)
      .read({ all: true })
      .flatMap((container) => {
        const parsed = container.getParsedEnvelope();
        return parsed
          ? [{ container, parsed, eventId: eventSummary(parsed).eventId }]
          : [];
      });
    const eventIds = matchEventIds(
      events.map(({ eventId }) => eventId),
      reference,
    );
    if (eventIds.length > 1) {
      return c.json(
        {
          error: `Local event ID "${reference}" matches more than one event.`,
          code: AMBIGUOUS_EVENT_CODE,
          session: c.req.param("id"),
          reference,
          eventIds,
        },
        409,
      );
    }
    const match = events.find(({ eventId }) => eventId === eventIds[0]);
    if (!match) {
      return c.body(null, 404);
    }
    const event: InferOutput<typeof LocalEventSchema> = {
      ...describeEvent(match.container, match.parsed),
      envelope: match.parsed.envelope,
    };
    return c.json(event);
  });

  /** Decoded envelopes of a session, oldest first. */
  const parsedEnvelopes = (id: string): ParsedReceiverEnvelope[] =>
    sessionStore
      .getBuffer(id)
      .read({ all: true })
      .flatMap((container) => {
        const parsed = container.getParsedEnvelope();
        return parsed ? [parsed] : [];
      })
      .reverse();

  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id/traces`, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    const traces: InferOutput<typeof LocalTraceListSchema> = {
      traces: listTraces(parsedEnvelopes(id)),
    };
    return c.json(traces);
  });

  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id/logs`, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    return c.json({ logs: listLogs(parsedEnvelopes(id)) });
  });

  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id/traces/:traceId`, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    const reference = c.req.param("traceId");
    const found = findTrace(parsedEnvelopes(id), reference);
    if (!found) {
      return c.body(null, 404);
    }
    if ("matches" in found) {
      return c.json(
        {
          error: `Local trace ID "${reference}" matches more than one trace.`,
          code: AMBIGUOUS_TRACE_CODE,
          session: c.req.param("id"),
          reference,
          traceIds: found.matches,
        },
        409,
      );
    }
    const view: InferOutput<typeof LocalTraceViewSchema> = found.view;
    return c.json(view);
  });

  app.get(`${CONTROL_PLANE_PREFIX}/sessions/:id/envelopes/:envelopeId`, (c) => {
    const id = routeSessionId(c);
    if (!id) {
      return c.body(null, 404);
    }
    const container = sessionStore
      .getBuffer(id)
      .read({ envelopeId: c.req.param("envelopeId") })[0];
    if (!container) {
      return c.body(null, 404);
    }
    const envelope: InferOutput<typeof LocalEnvelopeSchema> = {
      contentType: container.getContentType(),
      data: Buffer.from(container.getData()).toString("base64"),
      id: c.req.param("envelopeId"),
    };
    return c.json(envelope);
  });

  // Sentry API routes for organization `@local`. Read-only, like a session's
  // stream, so they need no control token.
  mountLocalSentryApi(app, sessionStoreSource(sessionStore));

  app.post(`${CONTROL_PLANE_PREFIX}/daemon/stop`, (c) => {
    if (!onStop) {
      return c.body(null, 409);
    }
    setTimeout(onStop, 0);
    return c.body(null, 202);
  });

  return { app, sessionStore };
}
