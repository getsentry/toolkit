import { defineTool } from "../../internal/tool-helpers/define";
import type { ServerContext } from "../../types";
import {
  buildErrorSearchInputSchema,
  runSearchEvents,
  searchToolBase,
} from "../support/search-events/search";
import { EVENT_SEARCH_SYNTAX_POINTER } from "../support/search-events/search-syntax";
import { buildSearchEventsOutputSchema } from "../support/search-events/structured";

export const searchErrorsOutputSchema = buildSearchEventsOutputSchema("errors");

export default defineTool({
  ...searchToolBase("search_errors"),
  name: "search_errors",
  title: "Search Errors",
  description: `Search Sentry error events: exceptions, crashes, and stack traces, including top errors. Returns individual events, counts, aggregates, or a time series; for grouped issue lists, use search_issues. For log lines, including error-level logs, use search_logs. ${EVENT_SEARCH_SYNTAX_POINTER}`,
  inputSchema: buildErrorSearchInputSchema(),
  outputSchema: searchErrorsOutputSchema,
  async handler(params, context: ServerContext) {
    return await runSearchEvents({ ...params, dataset: "errors" }, context, {
      output: "structured",
    });
  },
});
