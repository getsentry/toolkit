import { z } from "zod";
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

export const listLocalEventsOutputSchema = z.object({
  session: z.string().describe("The session that was read."),
  events: z.array(localEventSchema),
  total: z.number().describe("Matching entries before the limit."),
});

export default defineTool({
  name: "list_local_events",
  title: "List Local Events",
  description:
    "List the errors, logs, transactions, spans, and other events a locally running app sent to Sentry Local (`sentry local run`), newest first, as one-line summaries. Start here for errors or logs from an app on this machine; open one with get_local_event. Not for production data in Sentry.",
  inputSchema: {
    session: ParamLocalSession.optional(),
    type: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Only entries of this type, such as error, message, transaction, log, or span.",
      ),
    limit: z.number().int().min(1).max(500).default(50),
  },
  outputSchema: listLocalEventsOutputSchema,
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
    const events = await reader.listEvents(session);
    if (!events) {
      throw localSessionNotFound(session);
    }
    const matching = params.type
      ? events.filter(({ type }) => type === params.type)
      : events;
    return structuredResult({
      session,
      events: matching.slice(0, params.limit).map(toLocalEventOutput),
      total: matching.length,
    });
  },
});
