/**
 * The `sentry local` reader that `sentry mcp` hands to mcp-core's local
 * tools (`list_local_sessions`, `list_local_events`, `get_local_event`). It
 * reads the running daemon's control plane, the same one the
 * `sentry local session|event` commands query, and never starts a daemon:
 * with none running there is nothing to read.
 */

import { UserInputError } from "@sentry/api/client";
import type {
  LocalEventDetailRecord,
  LocalEventLookup,
  LocalEventRecord,
  LocalSessionRecord,
  LocalTelemetryReader,
} from "@sentry/mcp-core/types";
import {
  getRunningLocalDaemon,
  type LocalDaemonState,
  requestLocalDaemon,
} from "./daemon.js";
import { AMBIGUOUS_EVENT_CODE } from "./event-lookup.js";
import { AMBIGUOUS_SESSION_CODE } from "./session-store.js";
import { sentry } from "../../lib/app-identity.js";
import { CliError } from "../../lib/errors.js";

/**
 * The running daemon, or undefined when none runs. A daemon that is alive
 * but does not answer is a retryable condition for the agent, not a server
 * failure.
 */
async function runningDaemon(): Promise<LocalDaemonState | undefined> {
  try {
    return await getRunningLocalDaemon();
  } catch (error) {
    if (error instanceof CliError) {
      throw new UserInputError(error.message);
    }
    throw error;
  }
}

/** GET a control-plane path; undefined for a 404 or when no daemon runs. */
async function getJson(path: string): Promise<unknown> {
  const state = await runningDaemon();
  if (!state) {
    return;
  }
  const response = await requestLocalDaemon(state, path);
  if (response.status === 404) {
    await response.body?.cancel();
    return;
  }
  if (!(response.ok || response.status === 409)) {
    await response.body?.cancel();
    throw new CliError(
      `Sentry Local control plane request failed with HTTP ${response.status}.`,
    );
  }
  const body: unknown = await response.json();
  // Older daemons refuse any read of a name that several open sessions share.
  if (isAmbiguousSession(body)) {
    throw new UserInputError(
      "That Sentry Local session name matches more than one session. Pass a session ID from list_local_sessions.",
    );
  }
  return body;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function isSessionList(
  body: unknown,
): body is { sessions: LocalSessionRecord[] } {
  return isObject(body) && "sessions" in body && Array.isArray(body.sessions);
}

function isEventList(body: unknown): body is { events: LocalEventRecord[] } {
  return isObject(body) && "events" in body && Array.isArray(body.events);
}

/** The control plane's 409 for an event ID prefix that matches several. */
function isAmbiguousEvent(body: unknown): body is { eventIds: unknown[] } {
  return (
    isObject(body) &&
    "code" in body &&
    body.code === AMBIGUOUS_EVENT_CODE &&
    "eventIds" in body &&
    Array.isArray(body.eventIds)
  );
}

/** The control plane's 409 for a session name that several sessions share. */
function isAmbiguousSession(body: unknown): boolean {
  return (
    isObject(body) && "code" in body && body.code === AMBIGUOUS_SESSION_CODE
  );
}

/** An `event view` answer: the entry's summary and its envelope. */
function isEventView(
  body: unknown,
): body is LocalEventRecord & { envelope: unknown } {
  return (
    isObject(body) &&
    "eventId" in body &&
    typeof body.eventId === "string" &&
    "envelope" in body
  );
}

function sessionPath(session: string): string {
  return `/sessions/${encodeURIComponent(session)}`;
}

/** The decoded items of a `[header, items]` envelope. */
function envelopeItems(envelope: unknown): LocalEventDetailRecord["items"] {
  const items: unknown = Array.isArray(envelope) ? envelope[1] : undefined;
  if (!Array.isArray(items)) {
    return [];
  }
  return items.flatMap((item: unknown) => {
    if (!Array.isArray(item)) {
      return [];
    }
    const [header, payload] = item as [unknown, unknown];
    const type =
      isObject(header) && "type" in header && typeof header.type === "string"
        ? header.type
        : "unknown";
    return isObject(payload) && !Array.isArray(payload)
      ? [{ type, payload: payload as Record<string, unknown> }]
      : [];
  });
}

/** Build the reader for this machine's Sentry Local daemon. */
export function createLocalTelemetryReader(): LocalTelemetryReader {
  return {
    captureCommand: sentry`local run`,
    async listSessions() {
      const body = await getJson("/sessions");
      return isSessionList(body) ? body.sessions : [];
    },
    async listEvents(session) {
      const body = await getJson(`${sessionPath(session)}/events`);
      return isEventList(body) ? body.events : undefined;
    },
    async getEvent(session, eventId): Promise<LocalEventLookup> {
      const body = await getJson(
        `${sessionPath(session)}/events/${encodeURIComponent(eventId)}`,
      );
      if (isAmbiguousEvent(body)) {
        return {
          status: "ambiguous",
          eventIds: body.eventIds.filter(
            (id): id is string => typeof id === "string",
          ),
        };
      }
      if (isEventView(body)) {
        const { envelope, ...summary } = body;
        return {
          status: "found",
          event: { ...summary, items: envelopeItems(envelope) },
        };
      }
      // The control plane answers 404 for a missing session and for a
      // missing event in it.
      return (await getJson(sessionPath(session))) === undefined
        ? { status: "session_not_found" }
        : { status: "not_found" };
    },
  };
}
