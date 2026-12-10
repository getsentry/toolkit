/**
 * sentry issue user-reports
 *
 * List the legacy user reports on an issue: what users said happened.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { listIssueUserReports, type UserReport } from "../../lib/api-client.js";
import { validateLimit } from "../../lib/arg-parsing.js";
import { sentry } from "../../lib/app-identity.js";
import { textParser } from "../../lib/completion-target.js";
import {
  advancePaginationState,
  buildPaginationContextKey,
  hasPreviousPage,
  resolveCursor,
} from "../../lib/db/pagination.js";
import { CommandOutput, listOf } from "../../lib/formatters/output.js";
import { type Column, formatTable } from "../../lib/formatters/table.js";
import { formatRelativeTime } from "../../lib/formatters/time-utils.js";
import { buildListCommand, paginationHint } from "../../lib/list-command.js";
import {
  jsonTransformListResult,
  type ListResult,
} from "../../lib/org-list.js";
import { withProgress } from "../../lib/polling.js";
import {
  ISSUE_FORMATS_HELP,
  type IssueTarget,
  issuePositional,
} from "./positional.js";
import { IssueUserReportSchema } from "../../generated/output-schemas/issue.js";
import type { IssueUserReport } from "../../output-schemas/issue.js";

/** Command key for pagination cursor storage */
export const PAGINATION_KEY = "issue-user-reports";

/** Most reports Sentry returns per page. */
const MAX_PER_PAGE = 100;
const DEFAULT_LIMIT = 25;

type UserReportsFlags = {
  readonly json: boolean;
  readonly fields?: string[];
  readonly limit: number;
  readonly cursor?: string;
};

/** A trimmed string, or null when blank. */
function orNull(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

/**
 * Sentry fills display names from the email or username when there is no
 * real name, so a name that only repeats one of those counts as missing.
 */
function realName(
  value: string | null | undefined,
  identities: readonly (string | null | undefined)[],
): string | null {
  const name = orNull(value);
  const lowered = name?.toLowerCase();
  return identities.some((identity) => identity?.toLowerCase() === lowered)
    ? null
    : name;
}

function mapEventUser(user: UserReport["user"]): IssueUserReport["user"] {
  if (!user) {
    return null;
  }
  const id = orNull(
    user.id === undefined || user.id === null ? null : String(user.id),
  );
  const username = orNull(user.username);
  const email = orNull(user.email);
  const mapped = {
    // Older serializers send sentinel strings when the event has no user ID
    id: id && !["none", "null"].includes(id.toLowerCase()) ? id : null,
    username,
    name: realName(user.name, [email, username]),
    email,
    ipAddress: orNull(user.ipAddress),
  };
  return Object.values(mapped).some((value) => value !== null) ? mapped : null;
}

/** The report JSON: the reporter's name and email, falling back to the event user. */
function mapUserReport(report: UserReport): IssueUserReport {
  const user = mapEventUser(report.user);
  const email = orNull(report.email) ?? user?.email ?? null;
  return {
    id: String(report.id),
    eventId: report.eventID ?? null,
    name:
      realName(report.name, [email, user?.email, user?.username]) ??
      user?.name ??
      null,
    email,
    comments: report.comments ?? "",
    dateCreated: report.dateCreated ?? null,
    user,
  };
}

const USER_REPORT_COLUMNS: Column<IssueUserReport>[] = [
  {
    header: "WHEN",
    value: (r) => formatRelativeTime(r.dateCreated ?? undefined),
    shrinkable: false,
  },
  {
    header: "FROM",
    value: (r) => tableCell(r.name ?? r.email ?? r.user?.username ?? "—"),
  },
  { header: "COMMENTS", value: (r) => tableCell(r.comments) },
  {
    header: "EVENT ID",
    value: (r) => (r.eventId ? `\`${r.eventId}\`` : "—"),
    shrinkable: false,
  },
];

type UserReportsResult = ListResult<IssueUserReport> & {
  hasMore: boolean;
  shortId: string;
};

function formatUserReports(result: UserReportsResult): string {
  if (result.items.length === 0) {
    return result.hasMore
      ? "No user reports on this page."
      : `No user reports on ${result.shortId}.`;
  }
  return `User reports on ${result.shortId}:\n\n${formatTable(result.items, USER_REPORT_COLUMNS, { maxWidth: 160 })}`;
}

export const userReportsCommand = buildListCommand("issue", {
  docs: {
    brief: "List the feedback users left on an issue's events",
    fullDescription:
      "List the user reports on an issue, newest first: feedback that users " +
      "left on one of its error events, with what they said, who they are, " +
      "and the event. These are the reports on the issue's User Feedback tab.\n\n" +
      "Reports come from the crash-report dialog, the user feedback API, and " +
      "User Feedback widget submissions that name an error event. Sentry also " +
      "shows them as feedback issues; `sentry feedback list` lists those, " +
      "along with feedback that isn't tied to an error.\n\n" +
      ISSUE_FORMATS_HELP,
    examples: [
      {
        description: "List the user reports on an issue",
        run: "issue user-reports CLI-G5",
      },
      {
        description: "Fetch the next page",
        run: "issue user-reports CLI-G5 -c next",
      },
      {
        description: "Output as JSON",
        run: "issue user-reports CLI-G5 --json",
      },
    ],
  },
  output: {
    human: formatUserReports,
    jsonTransform: (result: UserReportsResult, fields?: string[]) =>
      jsonTransformListResult(result, fields),
    schema: listOf(IssueUserReportSchema),
  },
  parameters: {
    positional: issuePositional({ command: "user-reports" }),
    flags: {
      limit: {
        kind: "parsed",
        parse: textParser((value: string) =>
          validateLimit(value, 1, MAX_PER_PAGE),
        ),
        brief: `Number of reports (1-${MAX_PER_PAGE})`,
        default: String(DEFAULT_LIMIT),
      },
    },
    aliases: { n: "limit" },
  },
  async *func(
    this: SentryContext,
    flags: UserReportsFlags,
    target: IssueTarget,
  ) {
    const { org, issue } = await target.resolved;
    const contextKey = buildPaginationContextKey(
      PAGINATION_KEY,
      `${org}/${issue.id}`,
      {},
    );
    const { cursor, direction } = resolveCursor(
      flags.cursor,
      PAGINATION_KEY,
      contextKey,
    );
    const { data: reports, nextCursor } = await withProgress(
      {
        message: `Fetching user reports for ${issue.shortId}...`,
        json: flags.json,
      },
      () => listIssueUserReports(org, issue.id, { limit: flags.limit, cursor }),
    );
    advancePaginationState(PAGINATION_KEY, contextKey, direction, nextCursor);
    const hasPrev = hasPreviousPage(PAGINATION_KEY, contextKey);
    const hasMore = !!nextCursor;

    const issueArg = target.raw ?? issue.shortId;
    const nav = paginationHint({
      hasMore,
      hasPrev,
      prevHint: sentry`issue user-reports ${issueArg} -c prev`,
      nextHint: sentry`issue user-reports ${issueArg} -c next`,
    });

    yield new CommandOutput<UserReportsResult>({
      items: reports.map(mapUserReport),
      hasMore,
      hasPrev,
      nextCursor,
      shortId: issue.shortId,
    });
    return { hint: nav || undefined };
  },
});
