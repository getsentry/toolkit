import { z } from "zod";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import type { ServerContext } from "../../types";
import {
  localSessionSchema,
  localTelemetryFromContext,
  toLocalSessionOutput,
} from "../support/local-telemetry";

export const listLocalSessionsOutputSchema = z.object({
  sessions: z.array(localSessionSchema),
});

export default defineTool({
  name: "list_local_sessions",
  title: "List Local Sessions",
  description:
    "List the Sentry Local sessions on this machine: telemetry a locally running app sent during development, captured by `sentry local run` with no Sentry account. Returns each session's ID, name, directory, and state, newest first. Not for production data in Sentry.",
  inputSchema: {},
  outputSchema: listLocalSessionsOutputSchema,
  skills: ["inspect"],
  requiredScopes: [],
  distributions: ["cli"],
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  async handler(_params, context: ServerContext) {
    const reader = localTelemetryFromContext(context);
    const sessions = await reader.listSessions();
    return structuredResult({
      sessions: sessions.map(toLocalSessionOutput),
    });
  },
});
