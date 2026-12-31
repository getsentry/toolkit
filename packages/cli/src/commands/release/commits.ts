/**
 * sentry release commits
 *
 * List the commits in a release, with cursor-based pagination.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type { SentryContext } from "../../context.js";
import { SentryCommitSchema } from "../../generated/output-schemas/release.js";
import { paginate } from "../../lib/api/infrastructure.js";
import { listReleaseCommitsPaginated } from "../../lib/api-client.js";
import { sentry } from "../../lib/app-identity.js";
import { buildCommand } from "../../lib/command.js";
import {
  advancePaginationState,
  buildPaginationContextKey,
  hasPreviousPage,
  resolveCursor,
} from "../../lib/db/pagination.js";
import { CommandOutput, listOf } from "../../lib/formatters/output.js";
import { type Column, formatTable } from "../../lib/formatters/table.js";
import { formatRelativeTime } from "../../lib/formatters/time-utils.js";
import {
  buildListLimitFlag,
  LIST_CURSOR_FLAG,
  paginationHint,
} from "../../lib/list-command.js";
import {
  jsonTransformListResult,
  type ListResult,
} from "../../lib/org-list.js";
import { withProgress } from "../../lib/polling.js";
import type { SentryCommit } from "../../output-schemas/release.js";
import { type ReleaseTarget, releaseParameter } from "./parse.js";

const PAGINATION_KEY = "release-commits";

const usageHint = () => sentry`release commits [<org>/]<version>`;

type CommitsFlags = {
  readonly limit: number;
  readonly cursor?: string;
  readonly json: boolean;
  readonly fields?: string[];
};

type CommitsResult = ListResult<SentryCommit> & { hasMore: boolean };

const COMMIT_COLUMNS: Column<SentryCommit>[] = [
  { header: "COMMIT", value: (c) => c.id.slice(0, 12), shrinkable: false },
  {
    header: "MESSAGE",
    value: (c) => tableCell(c.message?.split("\n")[0] || "—"),
  },
  {
    header: "AUTHOR",
    value: ({ author }) => tableCell(author?.name || author?.email || "—"),
  },
  {
    header: "REPOSITORY",
    value: (c) => tableCell(c.repository?.name || "—"),
  },
  {
    header: "DATE",
    value: (c) => formatRelativeTime(c.dateCreated),
    shrinkable: false,
  },
];

function formatCommitList({ items }: CommitsResult): string {
  if (items.length === 0) {
    return "No commits found for this release.";
  }
  return formatTable(items, COMMIT_COLUMNS);
}

export const commitsCommand = buildCommand({
  docs: {
    brief: "List commits in a release",
    fullDescription:
      "List the commits associated with a release.\n\n" +
      "Use `sentry release set-commits` to associate commits with it.",
    examples: [
      {
        description: "List commits in a release",
        run: "release commits 1.0.0",
      },
      {
        description: "List commits in a release in an explicit organization",
        run: "release commits my-org/1.0.0",
      },
      {
        description: "Fetch the next page",
        run: "release commits my-org/1.0.0 -c next",
      },
      {
        description: "Output as JSON",
        run: "release commits 1.0.0 --json",
      },
    ],
  },
  output: {
    human: formatCommitList,
    jsonTransform: (result: CommitsResult, fields?: string[]) =>
      jsonTransformListResult(result, fields),
    schema: listOf(SentryCommitSchema),
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        releaseParameter(usageHint, "[<org>/]<version> - Release version"),
      ],
    },
    flags: {
      limit: buildListLimitFlag("commits"),
      cursor: LIST_CURSOR_FLAG,
    },
    aliases: { n: "limit", c: "cursor" },
  },
  async *func(this: SentryContext, flags: CommitsFlags, target: ReleaseTarget) {
    const { version, org } = await target.resolved;

    const contextKey = buildPaginationContextKey(
      PAGINATION_KEY,
      `${org}/${version}`,
      {},
    );
    const { cursor, direction } = resolveCursor(
      flags.cursor,
      PAGINATION_KEY,
      contextKey,
    );

    const { data: items, nextCursor } = await withProgress(
      { message: "Fetching commits...", json: flags.json },
      () =>
        paginate({ limit: flags.limit, cursor }, (perPage, pageCursor) =>
          listReleaseCommitsPaginated(org, version, {
            perPage,
            cursor: pageCursor,
          }),
        ),
    );

    advancePaginationState(PAGINATION_KEY, contextKey, direction, nextCursor);
    const hasPrev = hasPreviousPage(PAGINATION_KEY, contextKey);
    const hasMore = nextCursor !== undefined;
    yield new CommandOutput({ items, hasMore, hasPrev, nextCursor });

    const nav = paginationHint({
      hasPrev,
      hasMore,
      prevHint: sentry`release commits ${org}/${version} -c prev`,
      nextHint: sentry`release commits ${org}/${version} -c next`,
    });
    const shown =
      items.length > 0 ? `Showing ${items.length} commit(s).` : undefined;
    return { hint: [shown, nav].filter(Boolean).join(" ") || undefined };
  },
});
