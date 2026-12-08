/**
 * Shared pieces of the `sentry local` tools: the reader lookup, session
 * selection, and the output shapes of sessions and entries.
 */
import { z } from "zod";
import { ConfigurationError, UserInputError } from "../../errors";
import type {
  LocalEventRecord,
  LocalSessionRecord,
  LocalTelemetryReader,
  ServerContext,
} from "../../types";

export const ParamLocalSession = z
  .string()
  .trim()
  .min(1)
  .describe(
    "Session ID or name from list_local_sessions. A name reads its newest open session. Omit it for the newest open session.",
  );

export const localSessionSchema = z.object({
  id: z.string(),
  label: z.string(),
  cwd: z.string().describe("Directory the captured command ran in."),
  state: z.enum(["open", "closed"]),
  createdAt: z.string(),
  lastActivityAt: z.string(),
  expiresAt: z
    .string()
    .optional()
    .describe("When a closed session is dropped."),
});

export const localEventSchema = z.object({
  eventId: z
    .string()
    .describe(
      "Pass to get_local_event. A replay segment is `<replay_id>:<segment_id>`.",
    ),
  type: z
    .string()
    .optional()
    .describe(
      "`error`, `message`, or the item type, such as `transaction`, `log`, or `span`.",
    ),
  level: z.string().optional(),
  title: z.string().optional(),
  timestamp: z.string().optional(),
  receivedAt: z.string().optional(),
  traceId: z.string().optional(),
  count: z.number().optional().describe("Logs or spans in a batch."),
  itemTypes: z.array(z.string()),
});

type LocalSessionOutput = z.output<typeof localSessionSchema>;
type LocalEventOutput = z.output<typeof localEventSchema>;

/** The session's reader, which only the CLI distribution sets. */
export function localTelemetryFromContext(
  context: ServerContext,
): LocalTelemetryReader {
  if (!context.localTelemetry) {
    throw new ConfigurationError(
      "Sentry Local telemetry is not available in this MCP server.",
    );
  }
  return context.localTelemetry;
}

function isoTime(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

export function toLocalSessionOutput(
  session: LocalSessionRecord,
): LocalSessionOutput {
  return {
    id: session.id,
    label: session.label,
    cwd: session.cwd,
    state: session.state === "open" ? "open" : "closed",
    createdAt: isoTime(session.createdAt),
    lastActivityAt: isoTime(session.lastActivityAt),
    ...(session.expiresAt !== undefined && {
      expiresAt: isoTime(session.expiresAt),
    }),
  };
}

/** An entry's summary, with only the fields set. */
export function toLocalEventOutput(event: LocalEventRecord): LocalEventOutput {
  return {
    eventId: event.eventId,
    ...(event.type !== undefined && { type: event.type }),
    ...(event.level !== undefined && { level: event.level }),
    ...(event.title !== undefined && { title: event.title }),
    ...(event.timestamp !== undefined && { timestamp: event.timestamp }),
    ...(event.receivedAt !== undefined && { receivedAt: event.receivedAt }),
    ...(event.traceId !== undefined && { traceId: event.traceId }),
    ...(event.count !== undefined && { count: event.count }),
    itemTypes: event.itemTypes,
  };
}

/**
 * The session a call reads: the one it names, or the newest open session,
 * or the newest session when none is open.
 */
export async function resolveLocalSession(
  reader: LocalTelemetryReader,
  session: string | undefined,
): Promise<string> {
  if (session) {
    return session;
  }
  const sessions = await reader.listSessions();
  const chosen =
    sessions.find(({ state }) => state === "open") ?? sessions.at(0);
  if (!chosen) {
    throw new UserInputError(
      `No Sentry Local sessions exist. Capture an app's telemetry with \`${reader.captureCommand} -- <command>\`, then try again.`,
    );
  }
  return chosen.id;
}

/** A session the daemon does not have, open or closed. */
export function localSessionNotFound(session: string): UserInputError {
  return new UserInputError(
    `Sentry Local session "${session}" was not found. Use list_local_sessions to see the sessions; closed sessions are kept for three hours, and all of them end when the Local daemon stops.`,
  );
}
