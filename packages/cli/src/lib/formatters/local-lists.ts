/**
 * Human output for `local session list`, `local session restart`, and
 * `local envelope list`. `--json` prints the control plane's answer as is.
 */

import { tableCell } from "@sentry/toolkit-core/markdown";
import type { LocalSession } from "../../commands/local/session-store.js";
import { sanitize } from "./local.js";
import { colorTag } from "./markdown.js";
import { type Column, formatTable } from "./table.js";
import { formatRelativeTime } from "./time-utils.js";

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
