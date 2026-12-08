import { z } from "zod";
import { UserInputError } from "../../errors";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import type { ServerContext } from "../../types";
import {
  ParamLocalSession,
  localEventSchema,
  localSessionNotFound,
  localTelemetryFromContext,
  resolveLocalSession,
  toLocalEventOutput,
} from "../support/local-telemetry";

/** Shortest event ID prefix the daemon looks up. */
const EVENT_ID_PREFIX_MIN_LENGTH = 8;

/**
 * Longest opaque payload kept, in characters. Attachments, replay
 * recordings, and profile chunks arrive as text or base64 in `data`, which
 * would fill the context without telling the agent anything.
 */
const MAX_OPAQUE_DATA_LENGTH = 2_000;

export const getLocalEventOutputSchema = z.object({
  session: z.string().describe("The session that was read."),
  event: localEventSchema,
  items: z.array(
    z.object({
      type: z.string(),
      payload: z
        .record(z.string(), z.unknown())
        .describe(
          "The item as the SDK sent it, such as the event with its exception, stack trace, breadcrumbs, and contexts.",
        ),
    }),
  ),
});

/** Drop a long opaque `data` string, keeping its length. */
function withoutOpaqueData(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const { data, ...rest } = payload;
  if (typeof data !== "string" || data.length <= MAX_OPAQUE_DATA_LENGTH) {
    return payload;
  }
  return { ...rest, dataOmitted: `${data.length} characters` };
}

export default defineTool({
  name: "get_local_event",
  title: "Get Local Event",
  description:
    "Get one event a locally running app sent to Sentry Local (`sentry local run`): the full error with its stack trace, breadcrumbs, and contexts, or the full transaction, log batch, or span batch. Find the ID with list_local_events. Not for production events in Sentry.",
  inputSchema: {
    session: ParamLocalSession.optional(),
    eventId: z
      .string()
      .trim()
      .min(EVENT_ID_PREFIX_MIN_LENGTH)
      .describe(
        `Event ID from list_local_events, or its first ${EVENT_ID_PREFIX_MIN_LENGTH} or more characters.`,
      ),
  },
  outputSchema: getLocalEventOutputSchema,
  skills: ["inspect"],
  requiredScopes: [],
  distributions: ["cli"],
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  async handler(params, context: ServerContext) {
    const reader = localTelemetryFromContext(context);
    const session = await resolveLocalSession(reader, params.session);
    const lookup = await reader.getEvent(session, params.eventId);
    if (lookup.status === "ambiguous") {
      throw new UserInputError(
        `Event ID "${params.eventId}" matches more than one event in Sentry Local session "${session}": ${lookup.eventIds.join(", ")}. Pass the full event ID.`,
      );
    }
    if (lookup.status === "session_not_found") {
      throw localSessionNotFound(session);
    }
    if (lookup.status === "not_found") {
      throw new UserInputError(
        `Event "${params.eventId}" was not found in Sentry Local session "${session}". Use list_local_events to see its events; a session keeps only its most recent envelopes.`,
      );
    }
    const { event } = lookup;
    return structuredResult({
      session,
      event: toLocalEventOutput(event),
      items: event.items.map(({ type, payload }) => ({
        type,
        payload: withoutOpaqueData(payload),
      })),
    });
  },
});
