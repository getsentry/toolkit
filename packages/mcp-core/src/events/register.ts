/**
 * Serves the MCP Events extension (SEP-3415) on a server: `events/list`,
 * `events/poll` and `events/stream`.
 *
 * Events need protocol revision 2026-07-28, so a client only sees them on a
 * connection that negotiated it (see `startStdio`'s `factory` form). Webhook
 * delivery is not offered: the server runs on the user's machine and has no
 * way to reach a callback URL that isn't also local.
 */
import {
  type McpServer,
  ProtocolError,
  SUBSCRIPTION_ID_META_KEY,
} from "@modelcontextprotocol/server";
import {
  ApiAuthenticationError,
  ApiClientError,
  ApiNotFoundError,
  ApiPermissionError,
  ApiValidationError,
  isApiAuthenticationErrorDeep,
  type SentryApiService,
} from "../api-client/index";
import { apiServiceFromContext } from "../internal/tool-helpers/api";
import {
  isUnauthorizedHandled,
  withRoutedCredential,
} from "../internal/tool-helpers/credential-routing";
import { logIssue, logWarn } from "../telem/logging";
import type { ServerContext } from "../types";
import { isNumericId } from "../utils/slug-validation";
import {
  EVENTS_ACTIVE_NOTIFICATION,
  EVENTS_ERROR_NOTIFICATION,
  EVENTS_EVENT_NOTIFICATION,
  EVENTS_EXTENSION_ID,
  EVENTS_HEARTBEAT_NOTIFICATION,
  EVENTS_LIST_METHOD,
  EVENTS_POLL_METHOD,
  EVENTS_STREAM_METHOD,
  EVENTS_TERMINATED_NOTIFICATION,
  type EventCursor,
  EventsErrorCode,
  ListEventsParamsSchema,
  PollEventsParamsSchema,
  StreamEventsParamsSchema,
} from "./protocol";
import {
  CHECK_INTERVAL_MS,
  type CheckOptions,
  type CheckResult,
  checkForEvents,
  getEventSource,
  InvalidCursorError,
  type IssueEventSource,
  listEventDescriptors,
  type ResolvedSubscription,
  type SubscriptionArguments,
  SubscriptionArgumentsSchema,
} from "./sources";

/** Heartbeat bounds for push streams. On stdio, EOF already signals a dead server. */
const DEFAULT_HEARTBEAT_MS = 30_000;
const MIN_HEARTBEAT_MS = 5_000;
const MAX_HEARTBEAT_MS = 5 * 60_000;

export type EventsOptions = {
  /** Interval between checks of Sentry. Tests shorten it. */
  checkIntervalMs?: number;
};

type Subscription = {
  source: IssueEventSource;
  resolved: ResolvedSubscription;
};

function invalidParams(message: string): ProtocolError {
  return new ProtocolError(EventsErrorCode.InvalidParams, message);
}

/** Maps a Sentry API failure to the error an events request answers with. */
function toProtocolError(error: unknown): ProtocolError {
  if (error instanceof ProtocolError) {
    return error;
  }
  if (error instanceof InvalidCursorError) {
    return invalidParams(error.message);
  }
  if (
    error instanceof ApiAuthenticationError ||
    error instanceof ApiPermissionError
  ) {
    return new ProtocolError(EventsErrorCode.Forbidden, "Forbidden", {
      reason: error.message,
    });
  }
  if (
    error instanceof ApiNotFoundError ||
    error instanceof ApiValidationError
  ) {
    return invalidParams(error.message);
  }
  return new ProtocolError(EventsErrorCode.InternalError, "UpstreamError", {
    reason: error instanceof Error ? error.message : String(error),
  });
}

/**
 * Logs a failed request or check. Sentry API 4xx responses and bad requests
 * are expected; anything else is a system failure and becomes an issue.
 */
function logFailure(error: unknown, method: string, eventName: string): void {
  const options = {
    loggerScope: ["events", method] as const,
    extra: { eventName },
  };
  if (
    error instanceof ApiClientError ||
    error instanceof InvalidCursorError ||
    error instanceof ProtocolError
  ) {
    logWarn(error, options);
    return;
  }
  logIssue(error, options);
}

type ParsedSubscription = {
  source: IssueEventSource;
  args: SubscriptionArguments;
};

/** Validates a subscription's arguments against the server's constraints. */
function parseSubscription(
  context: ServerContext,
  name: string,
  rawArguments: Record<string, unknown> | undefined,
): ParsedSubscription {
  const source = getEventSource(name);
  if (!source) {
    throw new ProtocolError(
      EventsErrorCode.NotFound,
      `Unknown event type: ${name}`,
      { kind: "event" },
    );
  }

  const { organizationSlug: orgConstraint, projectSlug: projectConstraint } =
    context.constraints;
  const parsed = SubscriptionArgumentsSchema.safeParse({
    ...(orgConstraint && { organizationSlug: orgConstraint }),
    ...(projectConstraint && { projectSlug: projectConstraint }),
    ...rawArguments,
  });
  if (!parsed.success) {
    throw invalidParams(
      `Invalid arguments for ${name}: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`,
    );
  }
  const args = parsed.data;
  if (
    (orgConstraint && args.organizationSlug !== orgConstraint) ||
    (projectConstraint && args.projectSlug !== projectConstraint)
  ) {
    throw new ProtocolError(EventsErrorCode.Forbidden, "Forbidden", {
      reason: "This server is limited to another organization or project.",
    });
  }
  return { source, args };
}

/** Looks up the project ID that issue search filters on. */
async function resolveSubscription(
  api: SentryApiService,
  { source, args }: ParsedSubscription,
): Promise<Subscription> {
  let projectId: string | undefined;
  if (args.projectSlug) {
    projectId = isNumericId(args.projectSlug)
      ? args.projectSlug
      : String(
          (
            await api.getProject({
              organizationSlug: args.organizationSlug,
              projectSlugOrId: args.projectSlug,
            })
          ).id,
        );
  }
  return {
    source,
    resolved: { ...args, ...(projectId !== undefined && { projectId }) },
  };
}

function check(
  api: SentryApiService,
  subscription: Subscription,
  options: CheckOptions,
): Promise<CheckResult> {
  return checkForEvents(
    api,
    subscription.source,
    subscription.resolved,
    options,
  );
}

/**
 * Runs `run` with an API client for the credential that tool calls for
 * `organizationSlug` use, so a subscription follows the CLI's stored logins.
 * After a 401 the credential is refreshed, the way a tool call refreshes it,
 * and `run` is tried once more, so an expired token doesn't end a stream.
 */
async function withEventsApi<T>(
  context: ServerContext,
  organizationSlug: string,
  run: (api: SentryApiService) => Promise<T>,
): Promise<T> {
  const attempt = () =>
    withRoutedCredential(context, { organizationSlug }, (routed) =>
      run(apiServiceFromContext(routed)),
    );
  try {
    return await attempt();
  } catch (error) {
    if (!isApiAuthenticationErrorDeep(error)) {
      throw error;
    }
    // A routed credential was already refreshed by withRoutedCredential.
    if (!isUnauthorizedHandled(error)) {
      const token = await Promise.resolve(
        context.onUpstreamUnauthorized?.(),
      ).catch(() => undefined);
      if (!token) {
        throw error;
      }
      context.accessToken = token;
    }
    return await attempt();
  }
}

/** Waits `ms`, or less if `signal` aborts. Resolves `true` when it aborted. */
function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(true);
      return;
    }
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve(signal.aborted);
    }
  });
}

/**
 * Registers the events methods on `server` and declares the extension.
 * Must run before the server connects.
 */
export function registerEvents(
  server: McpServer,
  serverContext: ServerContext,
  options: EventsOptions = {},
): void {
  // Own copy: a token refreshed after a 401 is stored here.
  const context = { ...serverContext };
  const checkIntervalMs = options.checkIntervalMs ?? CHECK_INTERVAL_MS;
  const protocol = server.server;

  protocol.setRequestHandler(
    EVENTS_LIST_METHOD,
    { params: ListEventsParamsSchema },
    async () => ({ resultType: "complete", events: listEventDescriptors() }),
  );

  protocol.setRequestHandler(
    EVENTS_POLL_METHOD,
    { params: PollEventsParamsSchema },
    async (params) => {
      try {
        const parsed = parseSubscription(
          context,
          params.name,
          params.arguments,
        );
        const result = await withEventsApi(
          context,
          parsed.args.organizationSlug,
          async (api) =>
            await check(api, await resolveSubscription(api, parsed), {
              cursor: params.cursor,
              maxAgeMs: params.maxAgeMs,
              maxEvents: params.maxEvents,
            }),
        );
        // Poll carries the cursor on the result, not on each event.
        return {
          resultType: "complete",
          events: result.events.map(({ cursor: _cursor, ...event }) => event),
          cursor: result.cursor,
          truncated: result.truncated,
          hasMore: result.hasMore,
          nextPollMs: checkIntervalMs,
        };
      } catch (error) {
        logFailure(error, "poll", params.name);
        throw toProtocolError(error);
      }
    },
  );

  protocol.setRequestHandler(
    EVENTS_STREAM_METHOD,
    { params: StreamEventsParamsSchema },
    async (params, ctx) => {
      const subscriptionId = ctx.mcpReq.id;
      const meta = { [SUBSCRIPTION_ID_META_KEY]: subscriptionId };
      const signal = ctx.mcpReq.signal;
      const heartbeatMs = Math.min(
        Math.max(params.heartbeatMs ?? DEFAULT_HEARTBEAT_MS, MIN_HEARTBEAT_MS),
        MAX_HEARTBEAT_MS,
      );

      // An invalid subscription is answered with an error and opens no stream.
      let organizationSlug: string;
      let subscription: Subscription;
      let first: CheckResult;
      try {
        const parsed = parseSubscription(
          context,
          params.name,
          params.arguments,
        );
        organizationSlug = parsed.args.organizationSlug;
        ({ subscription, first } = await withEventsApi(
          context,
          organizationSlug,
          async (api) => {
            const resolved = await resolveSubscription(api, parsed);
            return {
              subscription: resolved,
              first: await check(api, resolved, {
                cursor: params.cursor,
                maxAgeMs: params.maxAgeMs,
              }),
            };
          },
        ));
      } catch (error) {
        logFailure(error, "stream", params.name);
        throw toProtocolError(error);
      }

      const notify = (method: string, body: Record<string, unknown>) =>
        ctx.mcpReq.notify({ method, params: { ...body, _meta: meta } });

      await notify(EVENTS_ACTIVE_NOTIFICATION, {
        cursor: first.cursor,
        truncated: first.truncated,
        heartbeatMs,
      });

      let cursor: EventCursor = first.cursor;
      let lastSentAt = Date.now();
      let result = first;
      // oxlint-disable no-await-in-loop -- one subscription: each check starts from the cursor the previous one returned, and events go out in order
      while (!signal.aborted) {
        for (const event of result.events) {
          await notify(EVENTS_EVENT_NOTIFICATION, event);
          lastSentAt = Date.now();
        }
        cursor = result.cursor;

        // A backlog is drained at once; otherwise wait for the next check.
        if (!result.hasMore) {
          if (Date.now() - lastSentAt >= heartbeatMs) {
            await notify(EVENTS_HEARTBEAT_NOTIFICATION, { cursor });
            lastSentAt = Date.now();
          }
          if (await sleep(checkIntervalMs, signal)) {
            break;
          }
        }

        try {
          result = await withEventsApi(context, organizationSlug, (api) =>
            check(api, subscription, { cursor }),
          );
          if (result.truncated) {
            await notify(EVENTS_ACTIVE_NOTIFICATION, {
              cursor: result.cursor,
              truncated: true,
              heartbeatMs,
            });
            lastSentAt = Date.now();
          }
        } catch (error) {
          result = { events: [], cursor, truncated: false, hasMore: false };
          const protocolError = toProtocolError(error);
          const body = {
            error: {
              code: protocolError.code,
              message: protocolError.message,
              ...(protocolError.data !== undefined && {
                data: protocolError.data,
              }),
            },
          };
          logFailure(error, "stream", params.name);
          if (protocolError.code === EventsErrorCode.Forbidden) {
            await notify(EVENTS_TERMINATED_NOTIFICATION, body);
            break;
          }
          await notify(EVENTS_ERROR_NOTIFICATION, body);
          lastSentAt = Date.now();
        }
      }
      // oxlint-enable no-await-in-loop

      return { resultType: "complete", _meta: meta };
    },
  );

  protocol.registerCapabilities({ extensions: { [EVENTS_EXTENSION_ID]: {} } });
}
