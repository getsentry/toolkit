/**
 * Thread selection for an event's `threads` entry, shared by the CLI and the
 * MCP server so `event view --thread` and `get_event_stacktrace` pick the
 * same thread for the same selector.
 */

/** The thread fields selection reads; event payloads carry more. */
export type SelectableThread = {
  id?: string | number | null | undefined;
  name?: string | null | undefined;
  crashed?: boolean | null | undefined;
  stacktrace?: { frames?: readonly unknown[] | undefined } | null | undefined;
};

export type ThreadSelection<T> =
  | { kind: "selected"; thread: T }
  | { kind: "not_found" | "ambiguous"; message: string };

/**
 * Select one thread. Without a selector, picks Sentry's default. A number
 * matches the thread ID. A string matches the exact thread name first, then
 * the thread ID when it is an integer.
 */
export function selectThread<T extends SelectableThread>(
  threads: readonly T[],
  selector: string | number | undefined,
): ThreadSelection<T> {
  if (selector === undefined) {
    const selected = selectSentryDefaultThread(threads);
    return selected
      ? { kind: "selected", thread: selected }
      : { kind: "not_found", message: "No threads were found." };
  }

  if (typeof selector === "number") {
    return selectUnique(
      threads,
      (thread) => String(thread.id) === String(selector),
      `No thread found with ID ${selector}.`,
      `Multiple threads matched ID ${selector}.`,
    );
  }

  const nameMatch = selectUnique(
    threads,
    (thread) => thread.name === selector,
    "",
    `Multiple threads matched name "${selector}".`,
  );
  if (nameMatch.kind !== "not_found") {
    return nameMatch;
  }

  if (/^-?\d+$/.test(selector)) {
    return selectUnique(
      threads,
      (thread) => String(thread.id) === selector,
      `No thread found with name or ID "${selector}".`,
      `Multiple threads matched ID ${selector}.`,
    );
  }

  return {
    kind: "not_found",
    message: `No thread found with name "${selector}".`,
  };
}

/**
 * Sentry's thread UI default: the crashed thread, otherwise the first thread
 * with a stack trace, otherwise the first thread.
 */
function selectSentryDefaultThread<T extends SelectableThread>(
  threads: readonly T[],
): T | undefined {
  return (
    threads.find((thread) => thread.crashed) ??
    threads.find((thread) => Boolean(thread.stacktrace?.frames?.length)) ??
    threads[0]
  );
}

function selectUnique<T>(
  threads: readonly T[],
  predicate: (thread: T) => boolean,
  notFoundMessage: string,
  ambiguousMessage: string,
): ThreadSelection<T> {
  const matches = threads.filter(predicate);
  const [match] = matches;

  if (!match) {
    return { kind: "not_found", message: notFoundMessage };
  }

  if (matches.length > 1) {
    return { kind: "ambiguous", message: ambiguousMessage };
  }

  return { kind: "selected", thread: match };
}
