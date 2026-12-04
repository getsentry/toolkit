import { defineTool } from "../../internal/tool-helpers/define";
import type { ServerContext } from "../../types";
import {
  buildTraceItemSearchInputSchema,
  runSearchEvents,
  searchToolBase,
} from "../support/search-events/search";
import { EVENT_SEARCH_SYNTAX_POINTER } from "../support/search-events/search-syntax";
import { buildSearchEventsOutputSchema } from "../support/search-events/structured";

export const searchLogsOutputSchema = buildSearchEventsOutputSchema("logs");

export default defineTool({
  ...searchToolBase("search_logs"),
  name: "search_logs",
  title: "Search Logs",
  description: `Search Sentry logs: application log lines at any severity. Returns individual events, counts, aggregates, or a time series; for grouped issue lists, use search_issues. For exceptions and crashes, use search_errors. ${EVENT_SEARCH_SYNTAX_POINTER} Use severity, not level: \`severity:[error,fatal]\`.`,
  inputSchema: buildTraceItemSearchInputSchema(),
  outputSchema: searchLogsOutputSchema,
  async handler(params, context: ServerContext) {
    return await runSearchEvents({ ...params, dataset: "logs" }, context, {
      output: "structured",
    });
  },
});
