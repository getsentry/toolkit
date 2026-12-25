/**
 * Issue view output types and formatters.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type { InferOutput } from "valibot";
import type { SentryIssue } from "../../types/index.js";
import { sentry } from "../app-identity.js";
import { getReplayIdFromEvent } from "../replay-search.js";
import type { IssueRelationType } from "../api-client.js";
import {
  formatEventDetails,
  formatIssueDetails,
  formatStatusLabel,
} from "./human.js";
import { filterFieldsIfSet } from "./json.js";
import { renderMarkdown } from "./markdown.js";
import { type Column, formatTable } from "./table.js";
import { formatRelativeTime } from "./time-utils.js";
import { omitUndefined } from "../omit-undefined.js";
import type { IssueViewOutputFields } from "../../output-schemas/issue.js";

/**
 * Data rendered for one issue: the issue, and the fields JSON output adds to
 * it ({@link IssueViewOutputFields}: the resolved org, or null when
 * resolution was unscoped; the latest event, or null when it could not be
 * loaded; related replays; the trace, or null when unavailable).
 */
export type SingleIssueViewData = InferOutput<typeof IssueViewOutputFields> & {
  /** Full issue details. */
  issue: SentryIssue;
  /** Pre-formatted span tree lines for human output only. */
  spanTreeLines?: string[];
  /** Why `relatedIssues` is null, when loading them failed. */
  relatedIssuesError?: string;
};

/** Aggregate issue view output for single- and multi-issue invocations. */
export type IssueViewData = {
  /** Successfully loaded issue views in request order. */
  issues: SingleIssueViewData[];
  /** Number of distinct issues requested before partial failures. */
  requestedCount: number;
};

const MAX_REPLAY_IDS_SHOWN = 3;

function formatReplaySection(org: string | null, replayIds: string[]): string {
  if (replayIds.length === 0) {
    return "";
  }

  const visibleReplayIds = replayIds.slice(0, MAX_REPLAY_IDS_SHOWN);
  const lines = ["### Related Replays", ""];

  for (const replayId of visibleReplayIds) {
    if (org) {
      lines.push(
        `- \`${replayId}\` (view: \`${sentry`replay view ${org}/${replayId}`}\`)`,
      );
    } else {
      lines.push(`- \`${replayId}\``);
    }
  }

  const remainingCount = replayIds.length - visibleReplayIds.length;
  if (remainingCount > 0) {
    lines.push(
      `- ${remainingCount} more related replay${remainingCount === 1 ? "" : "s"}`,
    );
  }

  return renderMarkdown(lines.join("\n"));
}

type RelatedIssues = NonNullable<SingleIssueViewData["relatedIssues"]>;
type RelatedIssue = RelatedIssues["issues"][number];

const RELATION_LABELS: Partial<Record<string, string>> &
  Record<IssueRelationType, string> = {
  similar_stacktrace: "similar stack trace",
  same_trace: "same trace",
  contributing: "contributing",
  same_title: "same title",
  same_supergroup: "same root cause",
};

function relationLabel(type: string): string {
  return RELATION_LABELS[type] ?? type;
}

const RELATED_COLUMNS: Column<RelatedIssue>[] = [
  {
    header: "ISSUE",
    value: ({ shortId, permalink }) =>
      permalink ? `[${shortId}](${permalink})` : shortId,
    shrinkable: false,
  },
  { header: "TITLE", value: (issue) => tableCell(issue.title) },
  {
    header: "RELATION",
    value: ({ relations }) =>
      relations
        .map(({ type, score }) =>
          score === undefined
            ? relationLabel(type)
            : `${relationLabel(type)} (${Math.round(score * 100)}%)`,
        )
        .join(", "),
  },
  {
    header: "STATUS",
    value: ({ status }) => formatStatusLabel(status ?? undefined),
    shrinkable: false,
  },
  {
    header: "LAST SEEN",
    value: ({ lastSeen }) => formatRelativeTime(lastSeen ?? undefined),
    shrinkable: false,
  },
];

function formatRelatedIssues({ issues, types }: RelatedIssues): string {
  const found = issues.length > 0;
  // A type that failed may have missed issues. One that doesn't apply to the
  // issue only helps explain an empty result.
  const notes = types
    .filter(
      ({ status }) =>
        status === "unavailable" || (!found && status === "not_applicable"),
    )
    .map(
      ({ type, status, detail }) =>
        `Not checked: ${relationLabel(type)}. ${detail ?? status}`,
    );
  return [
    found ? formatTable(issues, RELATED_COLUMNS) : "No related issues found.",
    ...notes,
  ].join("\n");
}

function formatRelatedSection(data: SingleIssueViewData): string | undefined {
  if (data.relatedIssues === undefined) {
    return;
  }
  const body = data.relatedIssues
    ? formatRelatedIssues(data.relatedIssues)
    : `Could not load related issues: ${data.relatedIssuesError}`;
  return `\n${renderMarkdown("### Related Issues")}\n\n${body}`;
}

function formatSingleIssueView(data: SingleIssueViewData): string {
  const parts = [formatIssueDetails(data.issue)];
  const eventReplayId = data.event
    ? getReplayIdFromEvent(data.event)
    : undefined;

  if (data.event) {
    parts.push(
      formatEventDetails(data.event, "Latest Event", data.issue.permalink),
    );
  }

  const additionalReplayIds = eventReplayId
    ? data.replayIds.filter((replayId) => replayId !== eventReplayId)
    : data.replayIds;
  const replaySection = formatReplaySection(data.org, additionalReplayIds);
  if (replaySection) {
    parts.push(replaySection);
  }

  if (data.spanTreeLines && data.spanTreeLines.length > 0) {
    parts.push(data.spanTreeLines.join("\n"));
  }

  const relatedSection = formatRelatedSection(data);
  if (relatedSection) {
    parts.push(relatedSection);
  }

  return parts.join("\n");
}

/**
 * Format one or more issue views for terminal output.
 *
 * @param data - Aggregate issue view output
 * @returns Rendered issue sections separated by horizontal rules
 */
export function formatIssueView(data: IssueViewData): string {
  return data.issues.map(formatSingleIssueView).join("\n\n---\n\n");
}

function flattenIssueView(entry: SingleIssueViewData, fields?: string[]) {
  return filterFieldsIfSet(
    {
      ...entry.issue,
      event: entry.event,
      org: entry.org,
      replayIds: entry.replayIds,
      trace: entry.trace,
      ...omitUndefined({
        seer: entry.seer,
        externalIssues: entry.externalIssues,
        relatedIssues: entry.relatedIssues,
      }),
    },
    fields,
  );
}

/**
 * Transform issue views for JSON output.
 *
 * A single requested issue preserves the historical flat-object shape.
 * Multiple requested issues always produce an array, including after partial
 * failures, so the output shape never depends on which request succeeded.
 *
 * @param data - Aggregate issue view output
 * @param fields - Optional issue fields to retain
 * @returns A flat issue object for one request, otherwise an array
 */
export function jsonTransformIssueView(data: IssueViewData, fields?: string[]) {
  if (data.requestedCount <= 1) {
    const [first] = data.issues;
    if (first) {
      return flattenIssueView(first, fields);
    }
  }
  return data.issues.map((entry) => flattenIssueView(entry, fields));
}
