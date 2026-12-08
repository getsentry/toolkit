/**
 * Thread selection for `sentry event view --thread`.
 *
 * Selection is shared with the MCP `get_event_stacktrace` tool through
 * toolkit-core, so both pick the same thread for the same selector.
 */

import { selectThread } from "@sentry/toolkit-core/event-threads";
import { inlineCode, tableCell, text } from "@sentry/toolkit-core/markdown";
import type { SentryEvent, Stacktrace, Thread } from "../types/index.js";
import { extractEntry, formatStacktraceMarkdown } from "./formatters/human.js";
import {
  colorTag,
  mdRow,
  mdTableHeader,
  renderMarkdown,
} from "./formatters/markdown.js";

/** One thread, without its stack trace, for picking another selector. */
export type EventThreadSummary = {
  id: string | number | null;
  name: string | null;
  state: string | null;
  crashed: boolean;
  current: boolean;
  frameCount: number;
};

/** The thread `--thread` selected, or why none was. */
export type EventThreadSelection = {
  status: "selected" | "not_found" | "ambiguous" | "no_threads";
  /** Why no thread was selected; null when one was */
  message: string | null;
  /** The selected thread, with its stack trace */
  thread: Thread | null;
  /** Every thread, when the selector matched none or several */
  availableThreads: EventThreadSummary[] | null;
  /** The event-level stack trace of an event without threads */
  stacktrace: Stacktrace | null;
};

const SELECTOR_HINT = "Pass --thread a thread ID or exact thread name.";

function summarizeThread(thread: Thread): EventThreadSummary {
  return {
    id: thread.id ?? null,
    name: thread.name || null,
    state: thread.state || null,
    crashed: thread.crashed === true,
    current: thread.current === true,
    frameCount: thread.stacktrace?.frames?.length ?? 0,
  };
}

/**
 * Select one of the event's threads.
 *
 * @param selector - Thread ID or exact name; undefined picks Sentry's
 *   default, the crashed thread, else the first with a stack trace
 */
export function selectEventThread(
  event: SentryEvent,
  selector: string | undefined,
): EventThreadSelection {
  const threads = extractEntry(event, "threads")?.data.values ?? [];
  if (threads.length === 0) {
    const stacktrace = extractEntry(event, "stacktrace")?.data;
    const hasFrames = Boolean(stacktrace?.frames?.length);
    return {
      status: "no_threads",
      message: hasFrames
        ? "This event has no threads. Its event-level stack trace is in stacktrace."
        : "This event has no threads or stack trace.",
      thread: null,
      availableThreads: null,
      stacktrace: hasFrames && stacktrace ? stacktrace : null,
    };
  }

  const selected = selectThread(threads, selector);
  if (selected.kind !== "selected") {
    return {
      status: selected.kind,
      message: `${selected.message} ${SELECTOR_HINT}`,
      thread: null,
      availableThreads: threads.map(summarizeThread),
      stacktrace: null,
    };
  }
  return {
    status: "selected",
    message: null,
    thread: selected.thread,
    availableThreads: null,
    stacktrace: null,
  };
}

function threadFlags(thread: EventThreadSummary): string {
  return [
    thread.crashed ? "crashed" : undefined,
    thread.current ? "current" : undefined,
    thread.state ?? undefined,
  ]
    .filter(Boolean)
    .join(", ");
}

function threadHeading(thread: Thread): string {
  const summary = summarizeThread(thread);
  const id = summary.id === null ? "" : ` ${inlineCode(String(summary.id))}`;
  const name = summary.name ? ` ${text(summary.name)}` : "";
  const flags = threadFlags(summary);
  return `### Thread${id}${name}${flags ? ` (${text(flags)})` : ""}`;
}

function formatThreadTable(threads: EventThreadSummary[]): string {
  return [
    mdTableHeader(["ID", "Name", "State", "Frames:"]).trimEnd(),
    ...threads.map((thread) =>
      mdRow([
        thread.id === null ? "" : inlineCode(String(thread.id)),
        tableCell(thread.name ?? ""),
        tableCell(threadFlags(thread)),
        String(thread.frameCount),
      ]).trimEnd(),
    ),
  ].join("\n");
}

/**
 * Human-readable section for the `--thread` selection: the selected thread's
 * stack trace, or why none was selected and the threads to pick from.
 */
export function formatEventThreadSelection(
  selection: EventThreadSelection,
  eventPlatform?: string,
): string {
  const lines: string[] = [];
  if (selection.thread) {
    lines.push(threadHeading(selection.thread), "");
    const stacktrace = selection.thread.stacktrace
      ? formatStacktraceMarkdown(selection.thread.stacktrace, eventPlatform)
      : "";
    lines.push(
      stacktrace || colorTag("muted", "This thread has no stack trace."),
    );
  } else {
    lines.push("### Thread", "", text(selection.message ?? ""));
    if (selection.availableThreads) {
      lines.push("", formatThreadTable(selection.availableThreads));
    }
    if (selection.stacktrace) {
      lines.push(
        "",
        formatStacktraceMarkdown(selection.stacktrace, eventPlatform),
      );
    }
  }
  return renderMarkdown(lines.join("\n"));
}
