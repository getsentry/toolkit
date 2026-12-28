import { defineTool } from "../../internal/tool-helpers/define";
import type { ServerContext } from "../../types";
import {
  buildTraceItemSearchInput,
  crossEventQueriesParam,
  runSearchEvents,
  searchToolBase,
} from "../support/search-events/search";
import { EVENT_SEARCH_SYNTAX_POINTER } from "../support/search-events/search-syntax";
import { buildSearchEventsOutputSchema } from "../support/search-events/structured";

export const searchTracesOutputSchema = buildSearchEventsOutputSchema("spans");

const searchInput = buildTraceItemSearchInput();

export default defineTool({
  ...searchInput,
  ...searchToolBase("search_traces"),
  name: "search_traces",
  title: "Search Traces",
  description: `Search Sentry traces and spans: requests, endpoints, HTTP and DB calls, and AI/LLM calls, for latency and throughput. Returns events, counts, aggregates, or a time series, optionally only for traces with a matching log, metric, or span. For exceptions, use search_errors; for log lines, use search_logs. ${EVENT_SEARCH_SYNTAX_POINTER}`,
  inputSchema: {
    ...searchInput.inputSchema,
    crossEventQueries: crossEventQueriesParam,
  },
  outputSchema: searchTracesOutputSchema,
  async handler(params, context: ServerContext) {
    return await runSearchEvents({ ...params, dataset: "spans" }, context, {
      output: "structured",
    });
  },
});
