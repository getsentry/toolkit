import { defineTool } from "../../internal/tool-helpers/define";
import type { ServerContext } from "../../types";
import {
  buildTraceItemSearchInputSchema,
  runSearchEvents,
  searchToolBase,
} from "../support/search-events/search";
import { EVENT_SEARCH_SYNTAX_POINTER } from "../support/search-events/search-syntax";
import { buildSearchEventsOutputSchema } from "../support/search-events/structured";

export const searchMetricsOutputSchema =
  buildSearchEventsOutputSchema("metrics");

export default defineTool({
  ...searchToolBase("search_metrics"),
  name: "search_metrics",
  title: "Search Metrics",
  description: `Search Sentry metrics: counters, gauges, and distributions, for values, percentiles, totals, and trends over time. Returns individual events, counts, and aggregates; for grouped issue lists, use search_issues. For latency recorded on spans, use search_traces. ${EVENT_SEARCH_SYNTAX_POINTER}`,
  inputSchema: buildTraceItemSearchInputSchema(
    "A single aggregate with the metric name, type, and unit. For example, use sum(value,request.count,counter,none) or sum_if(`region:us`,value,request.count,counter,none).",
  ),
  outputSchema: searchMetricsOutputSchema,
  async handler(params, context: ServerContext) {
    return await runSearchEvents({ ...params, dataset: "metrics" }, context, {
      output: "structured",
    });
  },
});
