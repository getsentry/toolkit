/**
 * The thread stack traces `sentry event view` shows besides exceptions.
 *
 * Thread selection and the structured JSON shape are shared with the MCP
 * `get_event_stacktrace` tool through toolkit-core, so both pick the same
 * thread for the same selector and describe it the same way.
 */

import {
  mapStructuredStacktrace,
  mapStructuredThread,
  mapStructuredThreadSummary,
  selectThread,
  type StructuredStacktrace,
  type StructuredThread,
} from "@sentry/toolkit-core/event-threads";
import { inlineCode, text } from "@sentry/toolkit-core/markdown";
import type { SentryEvent, Stacktrace, Thread } from "../types/index.js";
import { ValidationError } from "./errors.js";
import { extractEntry, formatStacktraceMarkdown } from "./formatters/human.js";
import { colorTag, renderMarkdown } from "./formatters/markdown.js";

/** The `--thread` value that selects every thread. */
export const ALL_THREADS = "@all";

/** The stack traces an event shows besides its exceptions. */
export type EventStacks = {
  /** The `--thread` value, or undefined for Sentry's default thread */
  selector: string | undefined;
  /** The default thread, the `--thread` match, or every thread with @all */
  threads: Thread[];
  /** The event-level stack trace of an event without threads */
  stacktrace: Stacktrace | null;
};

function describeThread(thread: Thread): string {
  const { id, name, crashed } = mapStructuredThreadSummary(thread);
  const label = [id === null ? undefined : String(id), name && `"${name}"`]
    .filter(Boolean)
    .join(" ");
  return crashed ? `${label} (crashed)` : label;
}

/**
 * Select the event's thread stack traces.
 *
 * @param selector - Thread ID, exact name, or {@link ALL_THREADS}; undefined
 *   picks Sentry's default, the crashed thread, else the first with a stack
 *   trace
 * @throws {ValidationError} When the selector matches no thread or several
 */
export function selectEventStacks(
  event: SentryEvent,
  selector: string | undefined,
): EventStacks {
  const threads = extractEntry(event, "threads")?.data.values ?? [];
  if (threads.length === 0) {
    if (selector !== undefined && selector !== ALL_THREADS) {
      throw new ValidationError(
        `Event ${event.eventID} has no threads. Omit --thread to see its stack traces.`,
        "thread",
      );
    }
    const stacktrace = extractEntry(event, "stacktrace")?.data ?? null;
    return {
      selector,
      threads: [],
      stacktrace: stacktrace?.frames?.length ? stacktrace : null,
    };
  }
  if (selector === ALL_THREADS) {
    return { selector, threads, stacktrace: null };
  }

  const selected = selectThread(threads, selector);
  if (selected.kind !== "selected") {
    throw new ValidationError(
      `${selected.message} Event ${event.eventID} has threads ${threads.map(describeThread).join(", ")}. ` +
        `Pass --thread a thread ID, exact name, or ${ALL_THREADS}.`,
      "thread",
    );
  }
  return { selector, threads: [selected.thread], stacktrace: null };
}

/** The `event view --json` fields for an event's stack traces. */
export function eventStacksJson(stacks: EventStacks): {
  threads: StructuredThread[];
  stacktrace: StructuredStacktrace | null;
} {
  return {
    threads: stacks.threads.map(mapStructuredThread),
    stacktrace: mapStructuredStacktrace(stacks.stacktrace),
  };
}

function threadHeading(thread: Thread): string {
  const summary = mapStructuredThreadSummary(thread);
  const id = summary.id === null ? "" : ` ${inlineCode(String(summary.id))}`;
  const name = summary.name ? ` ${text(summary.name)}` : "";
  const flags = [
    summary.crashed ? "crashed" : undefined,
    summary.current ? "current" : undefined,
    summary.state ?? undefined,
  ]
    .filter(Boolean)
    .join(", ");
  return `### Thread${id}${name}${flags ? ` (${text(flags)})` : ""}`;
}

/**
 * Human-readable sections for an event's stack traces. The default thread
 * shows only when it has frames: a crashed thread's stack is usually on its
 * exception. A thread picked with --thread always shows.
 */
export function formatEventStacks(
  stacks: EventStacks,
  eventPlatform?: string,
): string {
  const sections: string[] = [];
  for (const thread of stacks.threads) {
    const stacktrace = thread.stacktrace
      ? formatStacktraceMarkdown(thread.stacktrace, eventPlatform)
      : "";
    if (stacktrace || stacks.selector !== undefined) {
      sections.push(
        `${threadHeading(thread)}\n\n${stacktrace || colorTag("muted", "This thread has no stack trace.")}`,
      );
    }
  }
  if (stacks.stacktrace) {
    sections.push(
      `### Stack Trace\n\n${formatStacktraceMarkdown(stacks.stacktrace, eventPlatform)}`,
    );
  }
  return sections.length > 0 ? renderMarkdown(sections.join("\n\n")) : "";
}
