import type {
  LocalEventDetailRecord,
  LocalEventRecord,
  LocalSessionRecord,
  LocalTelemetryReader,
  ServerContext,
} from "../types";
import { getServerContext } from "../test-setup";

export const LOCAL_SESSIONS: LocalSessionRecord[] = [
  {
    id: "4f2c9a1e",
    label: "web",
    cwd: "/home/dev/web",
    state: "open",
    createdAt: Date.UTC(2026, 11, 8, 18, 0, 0),
    lastActivityAt: Date.UTC(2026, 11, 8, 18, 5, 0),
  },
  {
    id: "9b7d3c2a",
    label: "web",
    cwd: "/home/dev/web",
    state: "retained",
    createdAt: Date.UTC(2026, 11, 8, 16, 0, 0),
    lastActivityAt: Date.UTC(2026, 11, 8, 16, 30, 0),
    expiresAt: Date.UTC(2026, 11, 8, 19, 30, 0),
  },
];

export const LOCAL_ERROR_EVENT: LocalEventRecord = {
  eventId: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  itemTypes: ["event"],
  type: "error",
  level: "error",
  title: "TypeError: Cannot read properties of undefined (reading 'id')",
  timestamp: "2026-12-08T18:04:00.000Z",
  receivedAt: "2026-12-08T18:04:00.120Z",
  traceId: "0123456789abcdef0123456789abcdef",
};

export const LOCAL_LOG_EVENT: LocalEventRecord = {
  eventId: "env-2",
  itemTypes: ["log"],
  type: "log",
  level: "info",
  title: "GET /api/users 500",
  count: 3,
  receivedAt: "2026-12-08T18:04:01.000Z",
};

export const LOCAL_ERROR_DETAIL: LocalEventDetailRecord = {
  ...LOCAL_ERROR_EVENT,
  items: [
    {
      type: "event",
      payload: {
        event_id: LOCAL_ERROR_EVENT.eventId,
        level: "error",
        exception: {
          values: [
            {
              type: "TypeError",
              value: "Cannot read properties of undefined (reading 'id')",
              stacktrace: {
                frames: [
                  {
                    filename: "src/routes/users.ts",
                    function: "getUser",
                    lineno: 42,
                    in_app: true,
                  },
                ],
              },
            },
          ],
        },
      },
    },
    {
      type: "attachment",
      payload: { type: "attachment", data: "A".repeat(5_000) },
    },
  ],
};

/** A reader over the fixtures above, keyed by session ID or name. */
export function createFakeLocalTelemetry(
  overrides: Partial<LocalTelemetryReader> = {},
): LocalTelemetryReader {
  const findSession = (reference: string) =>
    LOCAL_SESSIONS.find(
      ({ id, label }) => id === reference || label === reference,
    );
  return {
    captureCommand: "sentry local run",
    async listSessions() {
      return LOCAL_SESSIONS;
    },
    async listEvents(session) {
      return findSession(session)
        ? [LOCAL_LOG_EVENT, LOCAL_ERROR_EVENT]
        : undefined;
    },
    async getEvent(session, eventId) {
      if (!findSession(session)) {
        return { status: "session_not_found" };
      }
      return LOCAL_ERROR_EVENT.eventId.startsWith(eventId)
        ? { status: "found", event: LOCAL_ERROR_DETAIL }
        : { status: "not_found" };
    },
    ...overrides,
  };
}

export function getLocalServerContext(
  reader: LocalTelemetryReader = createFakeLocalTelemetry(),
): ServerContext {
  return getServerContext({ distribution: "cli", localTelemetry: reader });
}
