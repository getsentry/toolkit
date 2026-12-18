/**
 * sentry snapshot list
 *
 * List an organization's preprod snapshots, newest first, optionally narrowed
 * to one project, app, or branch. Sentry SaaS only.
 */

import type { SentryContext } from "../../context.js";
import {
  listSnapshots,
  type SnapshotListItem,
} from "../../lib/api/preprod-artifacts.js";
import { sentry } from "../../lib/app-identity.js";
import { validateLimit } from "../../lib/arg-parsing.js";
import {
  parseText,
  parseVcsRef,
  textParser,
} from "../../lib/completion-target.js";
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
  buildListCommand,
  LIST_DEFAULT_LIMIT,
  LIST_MIN_LIMIT,
  ORG_ALL_TARGET_BRIEF,
  paginationHint,
  targetPatternExplanation,
} from "../../lib/list-command.js";
import {
  jsonTransformListResult,
  type ListEnvelope,
} from "../../lib/org-list.js";
import { withProgress } from "../../lib/polling.js";
import {
  type OrgOptionalTarget,
  orgOptionalTarget,
} from "../../lib/target-positional.js";
import { SnapshotListItemSchema } from "../../generated/output-schemas/snapshot.js";

const PAGINATION_KEY = "snapshot-list";

/** The API returns at most 100 snapshots per page. */
const MAX_LIMIT = 100;

type ListFlags = {
  readonly "app-id"?: string;
  readonly branch?: string;
  readonly limit: number;
  readonly json: boolean;
  readonly cursor?: string;
  readonly fresh: boolean;
  readonly fields?: string[];
};

/** One page of `snapshot list`. */
type SnapshotListResult = {
  snapshots: SnapshotListItem[];
  hasMore: boolean;
  hasPrev: boolean;
  nextCursor?: string | undefined;
  org: string;
  project?: string | undefined;
};

function parseLimit(value: string): number {
  return validateLimit(value, LIST_MIN_LIMIT, MAX_LIMIT);
}

function formatScope(org: string, project?: string): string {
  return project ? `${org}/${project}` : `${org}/`;
}

const SNAPSHOT_COLUMNS: Column<SnapshotListItem>[] = [
  { header: "ID", value: (s) => s.head_artifact_id },
  { header: "PROJECT", value: (s) => s.project_slug },
  { header: "APP", value: (s) => s.app_id ?? "" },
  { header: "BRANCH", value: (s) => s.vcs_info.head_ref ?? "" },
  { header: "COMMIT", value: (s) => s.vcs_info.head_sha?.slice(0, 7) ?? "" },
  { header: "IMAGES", value: (s) => String(s.image_count), align: "right" },
  { header: "STATE", value: (s) => s.state },
  { header: "UPLOADED", value: (s) => formatRelativeTime(s.date_added) },
];

function formatSnapshotList(result: SnapshotListResult): string {
  if (result.snapshots.length === 0) {
    return result.hasMore || result.hasPrev
      ? "No snapshots on this page."
      : "No snapshots found.";
  }
  const scope = result.project
    ? `${result.org}/${result.project}`
    : `${result.org} (all projects)`;
  return `Snapshots in ${scope}:\n\n${formatTable(result.snapshots, SNAPSHOT_COLUMNS)}`;
}

function jsonTransformSnapshotList(
  result: SnapshotListResult,
  fields?: string[],
): ListEnvelope<SnapshotListItem> {
  return jsonTransformListResult(
    {
      items: result.snapshots,
      hasMore: result.hasMore,
      hasPrev: result.hasPrev,
      nextCursor: result.nextCursor,
    },
    fields,
  );
}

function pageHint(
  direction: "next" | "prev",
  scope: string,
  flags: Pick<ListFlags, "app-id" | "branch" | "limit">,
): string {
  const parts = [sentry`snapshot list ${scope} -c ${direction}`];
  if (flags["app-id"]) {
    parts.push(`--app-id ${flags["app-id"]}`);
  }
  if (flags.branch) {
    parts.push(`--branch ${flags.branch}`);
  }
  if (flags.limit !== LIST_DEFAULT_LIMIT) {
    parts.push(`--limit ${flags.limit}`);
  }
  return parts.join(" ");
}

export const listCommand = buildListCommand("snapshot", {
  docs: {
    brief: "List snapshots",
    fullDescription:
      "List the snapshots uploaded to an organization, newest first.\n\n" +
      `${targetPatternExplanation()}\n\n` +
      "This feature only works with Sentry SaaS.\n\n" +
      "Alias: `sentry snapshots` → `sentry snapshot list`",
    examples: [
      {
        description: "List snapshots (organization auto-detected)",
        run: "snapshot list",
      },
      {
        description: "List snapshots across every project in an organization",
        run: "snapshot list my-org/",
      },
      {
        description: "List one app's snapshots on a branch",
        run: "snapshot list my-org/mobile --app-id com.example.app --branch main",
      },
      {
        description: "Fetch the next page",
        run: "snapshot list my-org/ -c next",
      },
      { description: "Output as JSON", run: "snapshot list --json" },
    ],
  },
  output: {
    human: formatSnapshotList,
    jsonTransform: jsonTransformSnapshotList,
    schema: listOf(SnapshotListItemSchema),
  },
  parameters: {
    positional: {
      kind: "tuple",
      parameters: [
        {
          placeholder: "org/project",
          brief: ORG_ALL_TARGET_BRIEF,
          parse: orgOptionalTarget,
          optional: true,
        },
      ],
    },
    flags: {
      "app-id": {
        kind: "parsed",
        parse: parseText,
        brief: "Only snapshots of this app ID (e.g. com.example.app)",
        optional: true,
      },
      branch: {
        kind: "parsed",
        parse: parseVcsRef,
        brief: "Only snapshots from this Git branch",
        optional: true,
      },
      limit: {
        kind: "parsed",
        parse: textParser(parseLimit),
        brief: `Number of snapshots (${LIST_MIN_LIMIT}-${MAX_LIMIT})`,
        default: String(LIST_DEFAULT_LIMIT),
      },
    },
    aliases: { n: "limit" },
  },
  async *func(
    this: SentryContext,
    flags: ListFlags,
    target: OrgOptionalTarget,
  ) {
    const { org, project } = await target.resolved;
    const scope = formatScope(org, project);
    const contextKey = buildPaginationContextKey("snapshot", scope, {
      app: flags["app-id"],
      branch: flags.branch,
      limit: String(flags.limit),
    });
    const { cursor, direction } = resolveCursor(
      flags.cursor,
      PAGINATION_KEY,
      contextKey,
    );

    const { data: snapshots, nextCursor } = await withProgress(
      {
        message: `Fetching snapshots (up to ${flags.limit})...`,
        json: flags.json,
      },
      () =>
        listSnapshots(org, {
          project,
          appId: flags["app-id"],
          branch: flags.branch,
          cursor,
          perPage: flags.limit,
        }),
    );

    advancePaginationState(PAGINATION_KEY, contextKey, direction, nextCursor);
    const hasPrev = hasPreviousPage(PAGINATION_KEY, contextKey);
    const hasMore = Boolean(nextCursor);
    const nav = paginationHint({
      hasPrev,
      hasMore,
      prevHint: pageHint("prev", scope, flags),
      nextHint: pageHint("next", scope, flags),
    });

    let hint: string | undefined;
    const first = snapshots[0];
    if (!first) {
      hint = nav ? `No snapshots on this page. ${nav}` : undefined;
    } else {
      const count = `Showing ${snapshots.length} snapshot${snapshots.length === 1 ? "" : "s"}.`;
      hint = nav
        ? `${count} ${nav}`
        : `${count} Use '${sentry`snapshot download ${first.head_artifact_id}`}' to download one.`;
    }

    yield new CommandOutput({
      snapshots,
      hasMore,
      hasPrev,
      nextCursor,
      org,
      project,
    });
    return { hint };
  },
});
