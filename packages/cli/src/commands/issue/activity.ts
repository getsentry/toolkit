/**
 * sentry issue activity
 *
 * Show an issue's activity feed: who resolved, archived, assigned, or
 * commented on it, and when.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import {
  getIssueActivity,
  type IssueActivity,
  type IssueActivityData,
  listIssueComments,
} from "../../lib/api-client.js";
import { validateLimit } from "../../lib/arg-parsing.js";
import { buildCommand } from "../../lib/command.js";
import { textParser } from "../../lib/completion-target.js";
import { type Column, formatTable } from "../../lib/formatters/table.js";
import { formatRelativeTime } from "../../lib/formatters/time-utils.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { withProgress } from "../../lib/polling.js";
import {
  ISSUE_FORMATS_HELP,
  type IssueTarget,
  issuePositional,
} from "./positional.js";
import { IssueActivityOutputSchema } from "../../generated/output-schemas/issue.js";
import type {
  IssueActivityEntry,
  IssueActivityOutput,
} from "../../output-schemas/issue.js";

/** Most entries Sentry returns for the feed, and per page of comments. */
const MAX_ACTIVITY = 100;
const DEFAULT_LIMIT = 25;

type ActivityFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly limit: number;
  readonly comments: boolean;
};

/** A non-blank string, or null. */
function nonBlank(value: string | null | undefined): string | null {
  return value?.trim() ? value : null;
}

/** The channel an action came through, from the activity's `source`. */
function activitySource(source: string | null | undefined): string | null {
  const [channel, client] = source?.split(":") ?? [];
  switch (channel) {
    case "api":
      return "via API";
    case "sentry-cli":
      return "via Sentry CLI";
    case "mcp":
      return client ? `${client} via MCP` : "via MCP";
    default:
      return null;
  }
}

/** Who did it: a Sentry App by name, else the user, else `system`. */
function activityAuthor(activity: IssueActivity): string {
  const { sentry_app: app, user } = activity;
  const actor =
    nonBlank(app?.name) ??
    nonBlank(app?.slug) ??
    nonBlank(user?.name) ??
    nonBlank(user?.email) ??
    nonBlank(user?.username) ??
    "system";
  // Sentry Apps are attributed by name rather than their API channel
  const source = app ? null : activitySource(activity.source);
  return source ? `${actor} (${source})` : actor;
}

/** Drops the undefined fields, so an entry only has the ones that apply. */
function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as Partial<T>;
}

type GitLink = NonNullable<IssueActivityData["commit"]>;

/** The repository and author of a linked commit or pull request. */
function gitLinkFields(link: GitLink) {
  const name = nonBlank(link.author?.name);
  const email = nonBlank(link.author?.email);
  return {
    id: String(link.id),
    repository: nonBlank(link.repository?.name),
    author: name || email ? { name, email } : null,
  };
}

function mapDetails(
  type: string,
  data: IssueActivityData,
): Partial<IssueActivityEntry> {
  const ignore = definedOnly({
    duration: data.ignoreDuration,
    count: data.ignoreCount,
    window: data.ignoreWindow,
    userCount: data.ignoreUserCount,
    userWindow: data.ignoreUserWindow,
    until: nonBlank(data.ignoreUntil) ?? undefined,
    untilEscalating: data.ignoreUntilEscalating,
  });
  const seerPullRequests = (data.pull_requests ?? []).flatMap((item) => {
    const url = nonBlank(item.pull_request?.pr_url);
    return url ? [url] : [];
  });
  const unmerged = type === "unmerge_source" || type === "unmerge_destination";
  const shortIdOf = (ref: IssueActivityData["source"]) => {
    const shortId = nonBlank(ref?.shortId);
    return shortId ? { shortId } : null;
  };
  return definedOnly({
    assignee:
      data.assignee === undefined
        ? undefined
        : {
            id: String(data.assignee),
            type: nonBlank(data.assigneeType),
            name: nonBlank(data.assigneeName),
            email: nonBlank(data.assigneeEmail),
          },
    version: nonBlank(data.version) ?? undefined,
    ignore: Object.keys(ignore).length > 0 ? ignore : undefined,
    commit: data.commit && {
      ...gitLinkFields(data.commit),
      message: data.commit.message?.split("\n")[0]?.trim() || null,
    },
    pullRequest: data.pullRequest && {
      ...gitLinkFields(data.pullRequest),
      title: nonBlank(data.pullRequest.title),
    },
    pullRequestUrls: seerPullRequests.length > 0 ? seerPullRequests : undefined,
    unmerge: unmerged
      ? {
          fingerprintCount: data.fingerprints?.length ?? 0,
          source: shortIdOf(data.source),
          destination: shortIdOf(data.destination),
        }
      : undefined,
    externalIssue:
      type === "create_issue"
        ? {
            title: nonBlank(data.title),
            provider: nonBlank(data.provider),
            location: nonBlank(data.location),
          }
        : undefined,
    age: type === "set_resolved_by_age" ? data.age : undefined,
    afterDays: type === "auto_set_ongoing" ? data.after_days : undefined,
  });
}

/**
 * The entry JSON for an activity: who, what, and when, plus the details of
 * the known activity types when the entry has no text.
 */
function mapActivity(activity: IssueActivity): IssueActivityEntry {
  const id = String(activity.id);
  const { data } = activity;
  const text =
    nonBlank(data?.text) ??
    nonBlank(data?.message) ??
    nonBlank(data?.reason) ??
    nonBlank(data?.description) ??
    // Seer root cause and solution activities carry a one-line summary
    nonBlank(data?.summary);
  const commentId =
    activity.commentId === null || activity.commentId === undefined
      ? null
      : String(activity.commentId);
  const type = activity.type ?? "activity";
  const entry: IssueActivityEntry = {
    id,
    type,
    author: activityAuthor(activity),
    dateCreated: activity.dateCreated ?? null,
    commentId: commentId !== null && commentId !== id ? commentId : null,
    text,
  };
  return text || !data ? entry : { ...entry, ...mapDetails(type, data) };
}

/** A one-line summary of what an entry records, for the human table. */
function entryDetails(entry: IssueActivityEntry): string {
  if (entry.text) {
    return entry.text;
  }
  const assignee = entry.assignee?.name ?? entry.assignee?.email;
  const parts = [
    assignee ? `to ${assignee}` : null,
    entry.version ? `in ${entry.version}` : null,
    entry.commit ? `commit ${entry.commit.message ?? entry.commit.id}` : null,
    entry.pullRequest
      ? `PR ${entry.pullRequest.title ?? entry.pullRequest.id}`
      : null,
    entry.externalIssue?.location ?? null,
    ...(entry.pullRequestUrls ?? []),
  ];
  return parts.filter(Boolean).join(", ");
}

const ACTIVITY_COLUMNS: Column<IssueActivityEntry>[] = [
  {
    header: "WHEN",
    value: (e) => formatRelativeTime(e.dateCreated ?? undefined),
    shrinkable: false,
  },
  { header: "TYPE", value: (e) => e.type, shrinkable: false },
  { header: "BY", value: (e) => tableCell(e.author) },
  { header: "DETAILS", value: (e) => tableCell(entryDetails(e)) },
];

function formatActivity(data: IssueActivityOutput): string {
  if (data.activity.length === 0) {
    return `No activity on ${data.shortId}.`;
  }
  return `Activity on ${data.shortId}:\n\n${formatTable(data.activity, ACTIVITY_COLUMNS)}`;
}

export const activityCommand = buildCommand({
  docs: {
    brief: "Show the activity feed and comments of an issue",
    fullDescription:
      "Show what happened to an issue, newest first: status and assignee " +
      "changes, comments, regressions, linked commits and pull requests, and " +
      "Seer runs, with who did each and when.\n\n" +
      `Sentry returns at most ${MAX_ACTIVITY} feed entries. --comments lists ` +
      "only the comments, including ones past that.\n\n" +
      ISSUE_FORMATS_HELP,
    examples: [
      {
        description: "Show the recent activity of an issue",
        run: "issue activity CLI-G5",
      },
      {
        description: "Show only the comments",
        run: "issue activity CLI-G5 --comments",
      },
      {
        description: "Show more entries, as JSON",
        run: "issue activity CLI-G5 --limit 100 --json",
      },
    ],
  },
  output: {
    human: formatActivity,
    schema: IssueActivityOutputSchema,
  },
  parameters: {
    positional: issuePositional({ command: "activity" }),
    flags: {
      limit: {
        kind: "parsed",
        parse: textParser((value: string) =>
          validateLimit(value, 1, MAX_ACTIVITY),
        ),
        brief: `Number of entries (1-${MAX_ACTIVITY})`,
        default: String(DEFAULT_LIMIT),
      },
      comments: {
        kind: "boolean",
        brief: "List only the comments on the issue",
        default: false,
      },
    },
    aliases: { n: "limit" },
  },
  async *func(this: SentryContext, flags: ActivityFlags, target: IssueTarget) {
    const { org, issue } = await target.resolved;
    const entries = await withProgress(
      {
        message: `Fetching ${flags.comments ? "comments" : "activity"} for ${issue.shortId}...`,
        json: flags.json,
      },
      () =>
        flags.comments
          ? listIssueComments(org, issue.id, flags.limit)
          : getIssueActivity(org, issue.id),
    );
    yield new CommandOutput({
      org,
      issueId: issue.id,
      shortId: issue.shortId,
      permalink: issue.permalink ?? null,
      activity: entries.slice(0, flags.limit).map(mapActivity),
    });
  },
});
