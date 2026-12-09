/**
 * Render the API's top-values aggregate without treating the returned subset
 * as the whole distribution. JSON retains the original API response.
 */

import { text } from "@sentry/toolkit-core/markdown";
import type { GetOrganizationIssueTagResponse } from "@sentry/api";
import { sanitize } from "./local.js";
import { renderMarkdown } from "./markdown.js";
import { fmtPct } from "./numbers.js";
import { type Column, formatTable } from "./table.js";

type TagValue = NonNullable<
  GetOrganizationIssueTagResponse["topValues"]
>[number];

function isFiniteCount(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function percentage(
  count: number | null | undefined,
  total: number | null | undefined,
): string {
  return fmtPct(
    isFiniteCount(count) && isFiniteCount(total) && total > 0
      ? (count / total) * 100
      : null,
  );
}

/** Show counts and shares of retained events, with any undisplayed remainder. */
export function formatIssueTags(tag: GetOrganizationIssueTagResponse): string {
  const values = tag.topValues ?? [];
  const total = isFiniteCount(tag.totalValues) ? tag.totalValues : null;
  const heading = renderMarkdown(
    `### ${text(sanitize(tag.key))} — top values\n\n` +
      `Total retained events: ${total ?? "unknown"}\n`,
  );
  if (values.length === 0) {
    return `${heading}\nNo top values returned.\n`;
  }

  const columns: Column<TagValue>[] = [
    {
      header: "VALUE",
      value: (row) =>
        text(
          sanitize(
            row.value === ""
              ? "(empty or missing)"
              : (row.value ?? "(unknown)"),
          ),
        ),
    },
    {
      header: "EVENTS",
      align: "right",
      value: (row) => (isFiniteCount(row.count) ? String(row.count) : "—"),
    },
    {
      header: "SHARE",
      align: "right",
      value: (row) => percentage(row.count, total),
    },
  ];
  let output = `${heading}\n${formatTable(values, columns)}\n`;

  // Null or non-finite counts are unknown, not zero. Only subtract a fully known subset.
  if (total !== null && values.every((row) => isFiniteCount(row.count))) {
    const displayed = values.reduce((sum, row) => sum + (row.count ?? 0), 0);
    const other = total - displayed;
    if (Number.isFinite(other) && other > 0) {
      output += `\nOther values (not shown): ${other} events (${percentage(other, total)}).\n`;
    }
  }
  return output;
}
