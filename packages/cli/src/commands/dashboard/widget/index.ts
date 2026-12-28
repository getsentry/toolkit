import { buildRouteMap } from "../../../lib/route-map.js";
import { addCommand } from "./add.js";
import { deleteCommand } from "./delete.js";
import { editCommand } from "./edit.js";

export const widgetRoute = buildRouteMap({
  routes: {
    add: addCommand,
    edit: editCommand,
    delete: deleteCommand,
  },
  docs: {
    brief: "Manage dashboard widgets",
    fullDescription:
      "Add, edit, or delete widgets in a Sentry dashboard.\n\n" +
      "Dashboards use a 6-column grid, so the widths of a row should sum to 6.\n\n" +
      "Display types (width × height):\n" +
      "  common:      big_number (2×1), line (3×2), area (3×2), bar (3×2), table (6×2)\n" +
      "  specialized: stacked_area (3×2), top_n (3×2), categorical_bar (3×2), text (3×2)\n" +
      "  internal:    details (3×2), wheel (3×2), rage_and_dead_clicks (3×2),\n" +
      "               server_tree (3×2), agents_traces_table (3×2)\n\n" +
      "Datasets (canonical name — accepted aliases, in any case):\n" +
      "  spans (default)               Durations, transactions, span attributes\n" +
      "  tracemetrics — metrics,       Custom metrics, on line, area, bar,\n" +
      "    metricsEnhanced             big_number, and categorical_bar widgets\n" +
      "  issue                         Issues\n" +
      "  error-events — errors, error  Error events\n" +
      "  logs — log                    Logs\n\n" +
      "Aggregates (spans): count, count_unique, sum, avg, percentile, p50, p75,\n" +
      "  p90, p95, p99, p100, eps, epm, any, min, max\n" +
      "Aggregates (error-events adds): count_if, count_at_least, last_seen,\n" +
      "  latest_event, var, stddev, cov, corr\n" +
      "Aliases: spm → epm, sps → eps, tpm → epm, tps → eps\n\n" +
      "tracemetrics queries are aggregation(value,metric_name,metric_type,unit),\n" +
      "such as p50(value,completion.duration_ms,distribution,none):\n" +
      "  metric_type: distribution, gauge, counter, set\n" +
      "  unit: none (if unspecified), byte, second, millisecond, ratio, etc.",
    hideRoute: {},
  },
});
