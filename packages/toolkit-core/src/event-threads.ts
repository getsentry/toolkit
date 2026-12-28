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

// ---------------------------------------------------------------------------
// Structured stack traces
// ---------------------------------------------------------------------------

/** The frame fields the structured shape reads; event payloads carry more. */
export type FrameInput = {
  filename?: string | null | undefined;
  absPath?: string | null | undefined;
  module?: string | null | undefined;
  package?: string | null | undefined;
  function?: string | null | undefined;
  lineNo?: number | null | undefined;
  colNo?: number | null | undefined;
  inApp?: boolean | null | undefined;
  /** Sentry's `[lineNo, line]` source context */
  context?: ReadonlyArray<readonly [number, string | null]> | null | undefined;
  vars?: Record<string, unknown> | null | undefined;
};

export type StacktraceInput = {
  frames?: readonly FrameInput[] | undefined;
  framesOmitted?: readonly unknown[] | null | undefined;
};

export type ThreadInput = {
  id?: string | number | null | undefined;
  name?: string | null | undefined;
  state?: string | null | undefined;
  crashed?: boolean | null | undefined;
  current?: boolean | null | undefined;
  stacktrace?: StacktraceInput | null | undefined;
};

/**
 * One stack frame, as the CLI's `event view --json` and the MCP tools return
 * it. Fields with no value are left out.
 */
export type StructuredFrame = {
  filename?: string;
  /** Present only when it differs from filename */
  absPath?: string;
  module?: string;
  package?: string;
  function?: string;
  lineNo?: number;
  colNo?: number;
  /** Present on application frames */
  inApp?: true;
  /** The source line at lineNo */
  contextLine?: string;
  /** Up to 3 source lines before lineNo, on the most relevant frame only */
  preContext?: string[];
  /** Up to 3 source lines after lineNo, on the most relevant frame only */
  postContext?: string[];
  /** Local variables, on the most relevant frame only */
  vars?: Record<string, unknown>;
};

export type StructuredStacktrace = {
  /** Most recent call last */
  frames: StructuredFrame[];
  framesOmitted: number | null;
  /** Library frames left out by `collapseLibraryFrames` */
  libraryFramesOmitted?: number;
};

export type StructuredThreadSummary = {
  id: number | string | null;
  name: string | null;
  state: string | null;
  crashed: boolean;
  current: boolean;
  frameCount: number;
};

export type StructuredThread = StructuredThreadSummary & {
  stacktrace: StructuredStacktrace | null;
};

/** Lines kept on each side of the detail frame's line, as the markdown frame view shows. */
const DETAIL_CONTEXT_LINES = 3;

/** A local variable whose JSON is longer than this is cut to this many characters. */
const MAX_VAR_LENGTH = 200;

/** A string worth returning: empty and whitespace-only strings carry nothing. */
export function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Selects Sentry's most relevant application frame: the last in-app frame. */
export function findMostRelevantInAppFrame<F extends FrameInput>(
  frames: readonly F[],
): F | undefined {
  for (let index = frames.length - 1; index >= 0; index--) {
    const frame = frames[index];
    if (frame?.inApp === true) {
      return frame;
    }
  }
  return undefined;
}

/** Source lines from Sentry's `[lineNo, line]` context between two line numbers. */
function contextLinesWithin(frame: FrameInput, from: number, to: number) {
  const lines = (frame.context ?? [])
    .filter(([contextLineNo]) => contextLineNo >= from && contextLineNo <= to)
    // Sentry emits `(lineno, null)` for a line it has no source for.
    .map(([, line]) => line ?? "");
  return lines.length > 0 ? lines : undefined;
}

/** Copies local variables key by key, cutting values whose JSON is too long. */
function mapVars(
  vars: Record<string, unknown> | null | undefined,
): Record<string, unknown> | undefined {
  if (!vars) {
    return undefined;
  }
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(vars)) {
    const json = JSON.stringify(value);
    mapped[key] =
      json.length > MAX_VAR_LENGTH
        ? `${json.slice(0, MAX_VAR_LENGTH)}…`
        : value;
  }
  return Object.keys(mapped).length > 0 ? mapped : undefined;
}

/**
 * Maps one upstream frame field by field and writes only the fields that have
 * a value. Raw addresses, symbols and source links stay out. Surrounding
 * context lines and variables go only on the detail frame.
 */
export function mapStructuredFrame(
  frame: FrameInput,
  { detail = false }: { detail?: boolean } = {},
): StructuredFrame {
  const mapped: StructuredFrame = {};
  const filename = nonEmptyString(frame.filename);
  const absPath = nonEmptyString(frame.absPath);
  const module = nonEmptyString(frame.module);
  const pkg = nonEmptyString(frame.package);
  const fn = nonEmptyString(frame.function);
  const lineNo = finiteNumber(frame.lineNo);
  const colNo = finiteNumber(frame.colNo);
  if (filename) mapped.filename = filename;
  if (absPath && absPath !== filename) mapped.absPath = absPath;
  if (module) mapped.module = module;
  if (pkg) mapped.package = pkg;
  if (fn) mapped.function = fn;
  if (lineNo !== null) mapped.lineNo = lineNo;
  if (colNo !== null) mapped.colNo = colNo;
  if (frame.inApp === true) mapped.inApp = true;
  if (lineNo !== null) {
    const contextLine = frame.context?.find(
      ([contextLineNo]) => contextLineNo === lineNo,
    )?.[1];
    if (contextLine != null) mapped.contextLine = contextLine;
  }
  if (!detail) {
    return mapped;
  }
  // Surrounding source lines need a line number; local variables do not.
  if (lineNo !== null) {
    const preContext = contextLinesWithin(
      frame,
      lineNo - DETAIL_CONTEXT_LINES,
      lineNo - 1,
    );
    const postContext = contextLinesWithin(
      frame,
      lineNo + 1,
      lineNo + DETAIL_CONTEXT_LINES,
    );
    if (preContext) mapped.preContext = preContext;
    if (postContext) mapped.postContext = postContext;
  }
  const vars = mapVars(frame.vars);
  if (vars) mapped.vars = vars;
  return mapped;
}

/** Sentry records omitted frames as a `[start, end]` index pair. */
export function countFramesOmitted(
  framesOmitted: readonly unknown[] | null | undefined,
): number | null {
  const [first, last] = framesOmitted ?? [];
  if (
    typeof first === "number" &&
    typeof last === "number" &&
    Number.isFinite(first) &&
    Number.isFinite(last)
  ) {
    return Math.max(0, last - first);
  }
  return null;
}

/** Frames kept from the end of a stack that has no in-app frame. */
const LIBRARY_ONLY_FRAMES_KEPT = 10;

/**
 * The frames to keep when library frames collapse: each in-app frame and its
 * neighbors, which show where application code enters and leaves a library.
 * A stack with no in-app frame keeps its most recent frames.
 */
function framesToKeep<F extends FrameInput>(frames: readonly F[]): Set<F> {
  const kept = new Set<F>();
  for (const [index, frame] of frames.entries()) {
    if (frame.inApp === true) {
      for (const neighbor of frames.slice(Math.max(0, index - 1), index + 2)) {
        kept.add(neighbor);
      }
    }
  }
  if (kept.size === 0) {
    for (const frame of frames.slice(-LIBRARY_ONLY_FRAMES_KEPT)) {
      kept.add(frame);
    }
  }
  return kept;
}

/**
 * Maps a stacktrace. With `detail`, the most relevant frame (the last in-app
 * frame, as Sentry picks it) also gets its surrounding context and variables.
 * With `collapseLibraryFrames`, runs of library frames away from application
 * code are left out and counted in `libraryFramesOmitted`.
 */
export function mapStructuredStacktrace(
  stacktrace: StacktraceInput | null | undefined,
  {
    detail = true,
    collapseLibraryFrames = false,
  }: { detail?: boolean; collapseLibraryFrames?: boolean } = {},
): StructuredStacktrace | null {
  const frames = stacktrace?.frames;
  if (!frames?.length) {
    return null;
  }
  const relevantFrame = detail ? findMostRelevantInAppFrame(frames) : undefined;
  const kept = collapseLibraryFrames ? framesToKeep(frames) : undefined;
  const mapped: StructuredStacktrace = {
    frames: frames
      .filter((frame) => !kept || kept.has(frame))
      .map((frame) =>
        mapStructuredFrame(frame, { detail: frame === relevantFrame }),
      ),
    framesOmitted: countFramesOmitted(stacktrace?.framesOmitted),
  };
  if (kept && kept.size < frames.length) {
    mapped.libraryFramesOmitted = frames.length - kept.size;
  }
  return mapped;
}

export function mapStructuredThreadSummary(
  thread: ThreadInput,
): StructuredThreadSummary {
  return {
    id: thread.id ?? null,
    name: nonEmptyString(thread.name),
    state: nonEmptyString(thread.state),
    crashed: thread.crashed === true,
    current: thread.current === true,
    frameCount: thread.stacktrace?.frames?.length ?? 0,
  };
}

export function mapStructuredThread(thread: ThreadInput): StructuredThread {
  return {
    ...mapStructuredThreadSummary(thread),
    stacktrace: mapStructuredStacktrace(thread.stacktrace),
  };
}
