/**
 * Human output for `local session list`, `local event list`,
 * `local trace list`, and `local envelope list`. `--json` prints the control
 * plane's answer as is.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import { uniqueEventIdPrefixes } from "../../commands/local/event-lookup.js";
import type { LocalLog } from "../../commands/local/log-list.js";
import type { LocalSession } from "../../commands/local/session-store.js";
import type { LocalTraceSummary } from "../../commands/local/trace-tree.js";
import { sanitize } from "./local.js";
import { formatSpanCounts } from "./local-trace.js";
import { colorTag } from "./markdown.js";
import { type Column, formatTable } from "./table.js";
import { formatLocalTime, formatRelativeTime } from "./time-utils.js";
import { formatTraceDuration } from "./trace.js";

/** One `local event list` entry, as the control plane describes it. */
type LocalEventListEntry = {
  readonly eventId: string;
  readonly type?: string;
  readonly level?: string;
  readonly title?: string;
  /** When the SDK recorded it, ISO 8601. */
  readonly timestamp?: string;
  /** When the receiver accepted the envelope, ISO 8601. */
  readonly receivedAt?: string;
  /** Logs in a log batch, or the spans of a span batch the tail counts. */
  readonly count?: number;
  /** Name of the run's process that sent it. */
  readonly process?: string;
};

/** One `local envelope list` entry. */
type LocalEnvelopeListEntry = {
  readonly id: string;
  readonly itemTypes: readonly string[];
};

const MISSING = colorTag("muted", "—");

/** Untrusted SDK or user text, made safe for one table cell. */
function cell(value: string | undefined): string {
  return value ? tableCell(sanitize(value)) : MISSING;
}

/**
 * The shortest unique prefix of each ID in `shown`. When a filter or
 * `--limit` cut the list, `data.sessionIds` holds every ID in the session,
 * so a prefix stays unique there and `view` still opens it.
 */
function idPrefixes(
  data: Record<string, unknown>,
  shown: readonly string[],
): Map<string, string> {
  const all = data["sessionIds"];
  return uniqueEventIdPrefixes(
    Array.isArray(all) && all.every((id) => typeof id === "string")
      ? all
      : shown,
  );
}

type SentByProcess = { readonly process?: string | undefined };

const PROCESS_COLUMN: Column<SentByProcess> = {
  header: "PROCESS",
  value: ({ process }) => cell(process),
  shrinkable: false,
};

/** Whether the entries come from more than one process, or some from none. */
const severalProcesses = (entries: readonly SentByProcess[]) =>
  new Set(entries.map(({ process }) => process)).size > 1;

/** The array at `data[key]`, or none when the daemon sent something else. */
function listOf<T>(data: Record<string, unknown>, key: string): T[] {
  const value = data[key];
  return Array.isArray(value) ? (value as T[]) : [];
}

const SESSION_COLUMNS: Column<LocalSession>[] = [
  { header: "ID", value: (session) => session.id, shrinkable: false },
  { header: "NAME", value: (session) => cell(session.label) },
  {
    header: "STATE",
    value: (session) => (session.state === "open" ? "open" : "closed"),
  },
  {
    header: "ACTIVE",
    value: (session) =>
      Number.isFinite(session.lastActivityAt)
        ? formatRelativeTime(new Date(session.lastActivityAt).toISOString())
        : MISSING,
  },
  {
    header: "DIRECTORY",
    value: (session) => cell(session.cwd),
    minWidth: "DIRECTORY".length,
    // The last folders tell sessions apart; the root rarely does.
    truncateFrom: "start",
  },
];

/** Format `local session list` output as a table of sessions. */
export function formatLocalSessionList(data: Record<string, unknown>): string {
  const sessions = listOf<LocalSession>(data, "sessions");
  if (sessions.length === 0) {
    return "No Local sessions found.";
  }
  return formatTable(sessions, SESSION_COLUMNS, { truncate: true });
}

/**
 * Format `local event list` output as a table. Each event shows the shortest
 * ID prefix (8 or more characters) that `local event view` opens.
 */
export function formatLocalEventList(data: Record<string, unknown>): string {
  const events = listOf<LocalEventListEntry>(data, "events");
  if (events.length === 0) {
    return "No events found.";
  }
  const prefixes = idPrefixes(
    data,
    events.map(({ eventId }) => eventId),
  );
  const columns: Column<LocalEventListEntry>[] = [
    {
      header: "ID",
      value: ({ eventId }) => cell(prefixes.get(eventId) ?? eventId),
      shrinkable: false,
    },
    {
      header: "TYPE",
      // Like the tail, which prints no `[0 spans]`.
      value: ({ type, count }) =>
        count ? `${cell(type)} (${count})` : cell(type),
    },
    { header: "LEVEL", value: ({ level }) => cell(level) },
    ...(severalProcesses(events) ? [PROCESS_COLUMN] : []),
    { header: "TITLE", value: ({ title }) => cell(title) },
    {
      header: "TIME",
      value: ({ timestamp, receivedAt }) =>
        formatLocalTime(timestamp ?? receivedAt),
      shrinkable: false,
    },
  ];
  return formatTable(events, columns, { truncate: true });
}

/**
 * Format `local trace list` output as a table. Each trace shows the shortest
 * ID prefix (8 or more characters) that `local trace view` opens.
 */
export function formatLocalTraceList(data: Record<string, unknown>): string {
  const traces = listOf<LocalTraceSummary>(data, "traces");
  if (traces.length === 0) {
    return "No traces found.";
  }
  const prefixes = idPrefixes(
    data,
    traces.map(({ traceId }) => traceId),
  );
  const columns: Column<LocalTraceSummary>[] = [
    {
      header: "TRACE",
      value: ({ traceId }) => cell(prefixes.get(traceId) ?? traceId),
      shrinkable: false,
    },
    { header: "ROOT", value: ({ root }) => cell(root) },
    {
      header: "DURATION",
      value: ({ durationMs }) =>
        durationMs === undefined ? MISSING : formatTraceDuration(durationMs),
      shrinkable: false,
    },
    {
      header: "SPANS",
      value: ({ spanCount, failedSpanCount }) =>
        formatSpanCounts(spanCount, failedSpanCount),
      shrinkable: false,
    },
    {
      header: "ERRORS",
      value: ({ errorCount }) => String(errorCount),
      shrinkable: false,
    },
    {
      header: "TIME",
      value: ({ startTimestamp }) =>
        startTimestamp === undefined
          ? MISSING
          : formatLocalTime(startTimestamp * 1000),
      shrinkable: false,
    },
  ];
  return formatTable(traces, columns, { truncate: true });
}

/**
 * The log table's columns; TRACE shows the prefix `trace view` opens, and
 * PROCESS shows only when the logs come from more than one.
 */
const logColumns = (
  prefixes: Map<string, string>,
  showProcess: boolean,
): Column<LocalLog>[] => [
  {
    header: "TIME",
    value: ({ timestamp }) =>
      timestamp === undefined ? MISSING : formatLocalTime(timestamp * 1000),
    shrinkable: false,
  },
  { header: "LEVEL", value: ({ level }) => cell(level), shrinkable: false },
  ...(showProcess ? [PROCESS_COLUMN] : []),
  { header: "MESSAGE", value: ({ body }) => cell(body) },
  {
    header: "TRACE",
    value: ({ traceId }) => cell(traceId && prefixes.get(traceId)),
    shrinkable: false,
  },
];

/** Format `local log list` output as a table, oldest log first. */
export function formatLocalLogList(data: Record<string, unknown>): string {
  const logs = listOf<LocalLog>(data, "logs");
  if (logs.length === 0) {
    return "No logs found.";
  }
  const prefixes = idPrefixes(
    data,
    logs.flatMap(({ traceId }) => (traceId ? [traceId] : [])),
  );
  return formatTable(logs, logColumns(prefixes, severalProcesses(logs)), {
    truncate: true,
  });
}

const ENVELOPE_COLUMNS: Column<LocalEnvelopeListEntry>[] = [
  { header: "ID", value: ({ id }) => cell(id), shrinkable: false },
  {
    header: "ITEMS",
    value: ({ itemTypes }) => cell(itemTypes.join(", ")),
  },
];

/** Format `local envelope list` output as a table of envelope IDs and item types. */
export function formatLocalEnvelopeList(data: Record<string, unknown>): string {
  const envelopes = listOf<LocalEnvelopeListEntry>(data, "envelopes");
  if (envelopes.length === 0) {
    return "No envelopes found.";
  }
  return formatTable(envelopes, ENVELOPE_COLUMNS, { truncate: true });
}

/** One `local session restart` entry. */
type LocalProcessListEntry = {
  readonly name: string;
  readonly command: string;
  readonly state: string;
  readonly pid?: number;
  readonly restarts: number;
  readonly exitCode?: number;
  readonly ready?: boolean;
};

/** Its state, with the exit code or that its readiness check fails. */
function describeState(process: LocalProcessListEntry): string {
  const { state, exitCode, ready } = process;
  if (exitCode !== undefined) return `${state} (${exitCode})`;
  return state === "running" && ready === false
    ? `${state} (not ready)`
    : state;
}

const PROCESS_COLUMNS: Column<LocalProcessListEntry>[] = [
  { header: "NAME", value: ({ name }) => cell(name), shrinkable: false },
  {
    header: "STATE",
    value: describeState,
  },
  {
    header: "PID",
    value: ({ pid }) => (pid === undefined ? MISSING : String(pid)),
  },
  { header: "RESTARTS", value: ({ restarts }) => String(restarts) },
  { header: "COMMAND", value: ({ command }) => cell(command) },
];

/** Format a session's processes as a table. */
export function formatLocalProcessList(data: Record<string, unknown>): string {
  const processes = listOf<LocalProcessListEntry>(data, "processes");
  if (processes.length === 0) {
    return "No processes found.";
  }
  return formatTable(processes, PROCESS_COLUMNS, { truncate: true });
}
