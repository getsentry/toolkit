/** Human output of the `dsn` commands: the public DSN fields and key settings shown in Sentry's Client Keys UI. */

import type { ProjectKey } from "@sentry/api";
import { inlineCode, tableCell, text } from "@sentry/toolkit-core/markdown";
import type { DsnKeyOutput } from "../../output-schemas/dsn.js";
import type { ProjectDsn } from "../api/projects.js";
import type { ListResult } from "../org-list.js";
import { mdKvTable, renderMarkdown } from "./markdown.js";
import { type Column, formatTable } from "./table.js";
import { formatDurationVerbose, formatRelativeTime } from "./time-utils.js";

/** A public DSN with the organization and project slugs used to find it. */
export type DsnListItem = ProjectDsn & {
  /** Organization slug shown in the project context. */
  org: string;
  /** Project slug shown in the project context. */
  project: string;
};

const COLUMNS: Column<DsnListItem>[] = [
  {
    header: "PROJECT",
    value: (item) => tableCell(`${item.org}/${item.project}`),
    minWidth: 24,
  },
  {
    header: "NAME",
    value: (item) => tableCell(item.name),
    minWidth: 12,
  },
  {
    header: "STATUS",
    value: (item) => (item.isActive ? "Enabled" : "Disabled"),
    minWidth: 8,
  },
  {
    header: "CREATED",
    value: (item) => formatRelativeTime(item.dateCreated ?? undefined),
    minWidth: 7,
  },
  {
    header: "DSN",
    value: (item) => tableCell(item.dsn),
    shrinkable: false,
  },
];

/** Render a DSN page, preserving the complete public DSN for copying. */
export function formatDsnList(result: ListResult<DsnListItem>): string {
  if (result.items.length === 0) {
    return "No DSNs found on this page.";
  }
  return formatTable(result.items, COLUMNS);
}

/**
 * The output fields of a client key: its settings and public DSN, without
 * the secret key, the legacy secret DSN, or the other ingest endpoints.
 */
export function toDsnKeyOutput(
  key: ProjectKey,
  org: string,
  project: string,
): DsnKeyOutput {
  return {
    org,
    project,
    id: key.id,
    name: key.name,
    isActive: key.isActive,
    rateLimit: key.rateLimit,
    browserSdkVersion: key.browserSdkVersion,
    dynamicSdkLoaderOptions: key.dynamicSdkLoaderOptions,
    dateCreated: key.dateCreated,
    dsn: key.dsn.public,
  };
}

/** Loader Script options, in the order Sentry's Client Keys page lists them. */
const LOADER_OPTIONS = [
  ["hasPerformance", "Tracing"],
  ["hasReplay", "Session Replay"],
  ["hasDebug", "Debug bundle"],
  ["hasFeedback", "User Feedback"],
  ["hasLogsAndMetrics", "Logs and metrics"],
] as const;

/** A key's rate limit, such as "1000 events per 1 hour". */
function formatRateLimit(rateLimit: DsnKeyOutput["rateLimit"]): string {
  return rateLimit
    ? `${rateLimit.count} events per ${formatDurationVerbose(rateLimit.window)}`
    : "None";
}

/**
 * Render a client key and its settings under a heading, with its DSN on a
 * line of its own so it copies without table padding.
 */
export function formatDsnKey(key: DsnKeyOutput, heading: string): string {
  const loader = LOADER_OPTIONS.filter(
    ([option]) => key.dynamicSdkLoaderOptions[option],
  ).map(([, label]) => label);
  const rows: [string, string][] = [
    ["Project", text(`${key.org}/${key.project}`)],
    ["Name", text(key.name)],
    ["ID", inlineCode(key.id)],
    ["Status", key.isActive ? "Enabled" : "Disabled"],
    ["Rate limit", formatRateLimit(key.rateLimit)],
    ["Loader SDK", text(key.browserSdkVersion)],
    ["Loader options", loader.length > 0 ? loader.join(", ") : "None"],
  ];
  const summary = renderMarkdown(`## ${heading}\n\n${mdKvTable(rows)}`);
  return `${summary}\n\nDSN:\n\n${key.dsn}`;
}
