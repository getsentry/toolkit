/**
 * sentry issue related
 *
 * Find the issues related to an issue, such as likely duplicates.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { IssueRelatedOutputSchema } from "../../generated/output-schemas/issue.js";
import {
  getRelatedIssues,
  ISSUE_RELATION_TYPES,
  type IssueRelationType,
} from "../../lib/api-client.js";
import { validateLimit } from "../../lib/arg-parsing.js";
import { buildCommand } from "../../lib/command.js";
import { textParser } from "../../lib/completion-target.js";
import { formatStatusLabel } from "../../lib/formatters/human.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { type Column, formatTable } from "../../lib/formatters/table.js";
import { formatRelativeTime } from "../../lib/formatters/time-utils.js";
import { withProgress } from "../../lib/polling.js";
import type { IssueRelatedOutput } from "../../output-schemas/issue.js";
import {
  ISSUE_FORMATS_HELP,
  type IssueTarget,
  issuePositional,
} from "./positional.js";

/** Most issues Sentry returns for each relation type. */
const MAX_PER_TYPE = 100;
const DEFAULT_LIMIT = 10;

type RelatedFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly limit: number;
  readonly type?: readonly IssueRelationType[];
};

type RelatedIssue = IssueRelatedOutput["relatedIssues"][number];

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
    value: ({ status }) => formatStatusLabel(status),
    shrinkable: false,
  },
  {
    header: "LAST SEEN",
    value: ({ lastSeen }) => formatRelativeTime(lastSeen ?? undefined),
    shrinkable: false,
  },
];

function formatRelatedIssues(data: IssueRelatedOutput): string {
  const { relatedIssues, relationTypes, shortId } = data;
  const found = relatedIssues.length > 0;
  // A type that failed may have missed issues. One that doesn't apply to the
  // issue only helps explain an empty result.
  const notes = relationTypes
    .filter(
      ({ status }) =>
        status === "unavailable" || (!found && status === "not_applicable"),
    )
    .map(
      ({ type, status, detail }) =>
        `Not checked: ${relationLabel(type)}. ${detail ?? status}`,
    );
  const result = found
    ? `Issues related to ${shortId}:\n\n${formatTable(relatedIssues, RELATED_COLUMNS)}`
    : `No related issues found for ${shortId}.`;
  return [result, ...notes].join("\n");
}

export const relatedCommand = buildCommand({
  docs: {
    brief: "Find issues related to an issue",
    fullDescription:
      "Find the issues related to an issue, such as likely duplicates to " +
      "check before you resolve or archive it. Issues related in more ways " +
      "come first.\n\n" +
      "Relation types:\n" +
      "  similar_stacktrace  Similar stack trace, in the same project\n" +
      "  same_trace          Errors in the same trace, in any project\n" +
      "  contributing        The errors behind a metric issue\n" +
      "  same_title          Same title in the same project, in the last 14 days\n" +
      "  same_supergroup     Same root cause according to Seer, in any project\n\n" +
      ISSUE_FORMATS_HELP,
    examples: [
      {
        description: "Find the issues related to an issue",
        run: "issue related CLI-G5",
      },
      {
        description: "Find only likely duplicates",
        run: "issue related CLI-G5 --type similar_stacktrace,same_title",
      },
      {
        description: "Output as JSON",
        run: "issue related CLI-G5 --json",
      },
    ],
  },
  output: {
    human: formatRelatedIssues,
    schema: IssueRelatedOutputSchema,
  },
  parameters: {
    positional: issuePositional({ command: "related" }),
    flags: {
      type: {
        kind: "enum",
        values: ISSUE_RELATION_TYPES,
        brief: `Look only for these relation types, repeatable or comma-separated: ${ISSUE_RELATION_TYPES.join(", ")}`,
        variadic: ",",
        optional: true,
      },
      limit: {
        kind: "parsed",
        parse: textParser((value: string) =>
          validateLimit(value, 1, MAX_PER_TYPE),
        ),
        brief: `Most issues to find for each relation type (1-${MAX_PER_TYPE})`,
        default: String(DEFAULT_LIMIT),
      },
    },
    aliases: { n: "limit" },
  },
  async *func(this: SentryContext, flags: RelatedFlags, target: IssueTarget) {
    const { org, issue } = await target.resolved;
    const related = await withProgress(
      {
        message: `Finding issues related to ${issue.shortId}...`,
        json: flags.json,
      },
      () =>
        getRelatedIssues(org, issue.id, {
          types: flags.type ?? ISSUE_RELATION_TYPES,
          limit: flags.limit,
        }),
    );
    yield new CommandOutput({
      org,
      issueId: issue.id,
      shortId: issue.shortId,
      permalink: issue.permalink ?? null,
      relatedIssues: related.data.map(({ issue: relatedIssue, relations }) => ({
        ...relatedIssue,
        relations,
      })),
      relationTypes: related.meta.types,
    });
  },
});
