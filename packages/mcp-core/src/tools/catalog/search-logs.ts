import { defineTool } from "../../internal/tool-helpers/define";
import type { ServerContext } from "../../types";
import {
  buildTraceItemSearchInputSchema,
  runSearchEvents,
  searchToolBase,
} from "../support/search-events/search";
import { buildSearchEventsOutputSchema } from "../support/search-events/structured";

export const searchLogsOutputSchema = buildSearchEventsOutputSchema("logs");

const datasetSearchInputSchema = buildTraceItemSearchInputSchema();

export default defineTool({
  ...searchToolBase("search_logs"),
  name: "search_logs",
  title: "Search Logs",
  description:
    "Search Sentry logs: application log lines at any severity. Returns individual events, counts, and aggregates; for trends over time, use render_sentry_chart; for grouped issue lists, use search_issues. For exceptions and crashes, use search_errors.",
  inputSchema: {
    ...datasetSearchInputSchema,
    query: datasetSearchInputSchema.query.describe(
      "Sentry search syntax, run as written. Put environment and release filters here. A rejected or empty search returns a suggested query. Regex filters are unquoted RE2: `message://timeout \\d+ms//`.",
    ),
  },
  outputSchema: searchLogsOutputSchema,
  async handler(params, context: ServerContext) {
    return await runSearchEvents({ ...params, dataset: "logs" }, context, {
      output: "structured",
    });
  },
});
