/**
 * Human output for `sentry timeseries-annotation list`.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type { TimeseriesAnnotation } from "../../output-schemas/timeseries-annotation.js";
import { colorTag } from "./markdown.js";
import { type Column, formatTable } from "./table.js";

const MISSING = colorTag("muted", "—");

/** Page the list command renders. Org and project stay out of JSON. */
export type TimeseriesAnnotationListResult = {
  annotations: TimeseriesAnnotation[];
  hasMore: boolean;
  hasPrev: boolean;
  nextCursor?: string | undefined;
  org: string;
  project?: string | undefined;
};

/**
 * Local timestamp for a table cell.
 * Invalid input stays as the server sent it.
 */
function cell(value: string | null | undefined): string {
  return value ? value : MISSING;
}

function formatTimestamp(timestamp: string | null | undefined): string {
  if (!timestamp) {
    return MISSING;
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return timestamp;
  }
  return date.toLocaleString("sv-SE");
}

const COLUMNS: Column<TimeseriesAnnotation>[] = [
  { header: "START", value: (row) => formatTimestamp(row.startTimestamp) },
  { header: "END", value: (row) => formatTimestamp(row.endTimestamp) },
  {
    header: "TYPE",
    value: (row) => row.annotationType,
    shrinkable: false,
  },
  { header: "SCOPE", value: (row) => cell(row.scope) },
  { header: "SEVERITY", value: (row) => cell(row.severity) },
  { header: "TITLE", value: (row) => tableCell(row.title), minWidth: 16 },
  {
    header: "DESCRIPTION",
    value: (row) => tableCell(row.description),
    shrinkable: true,
  },
];

/** Render one page of annotations, or the empty sentence. */
export function formatTimeseriesAnnotationList(
  result: TimeseriesAnnotationListResult,
): string {
  const scope = result.project
    ? `${result.org}/${result.project}`
    : `${result.org} (all projects)`;
  if (result.annotations.length === 0) {
    return `No timeseries annotations in ${scope}.`;
  }
  return `Annotations in ${scope}:\n\n${formatTable(result.annotations, COLUMNS, { truncate: true })}`;
}
