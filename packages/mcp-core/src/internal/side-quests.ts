import { getActiveSpan, metrics } from "@sentry/core";
import { inlineCode } from "@sentry/toolkit-core/markdown";
import { z } from "zod";
import {
  type ToolSession,
  formatToolCall,
  getToolCallRoute,
} from "./tool-helpers/tool-call-formatting";
import type { SuggestedActionValue } from "./tool-helpers/suggested-actions";
import { logWarn } from "../telem/logging";

/**
 * Side quests are optional detours a tool response points out, such as a
 * setup problem that would make future data easier to read. They are not
 * needed for the current task; `suggestedActions` covers that.
 *
 * A tool runs its detectors with `buildSideQuests`. Each detector returns one
 * quest or null, and the array order is the rank. See
 * docs/contributing/tool-responses.md#side-quests.
 */
export interface SideQuest {
  /** Stable snake_case handle, such as `js_source_maps`. */
  id: string;
  /** The problem and its fix, in one or two sentences. */
  tip: string;
  /** Calls that start the fix, named as the target tool. */
  next?: SideQuestCall[];
  /** A docs.sentry.io page for the fix. */
  docs?: string;
  /** One line per cause, when causes differ by file. */
  details?: string[] | undefined;
}

interface SideQuestCall {
  tool: string;
  args: Record<string, SuggestedActionValue>;
}

export interface SideQuestCandidate extends SideQuest {
  /** Lower comes first; ties keep detector order. */
  rank: number;
  /** Show the quest to a user at most once per period. Unset shows it every time. */
  repeat?: SideQuestRepeat;
}

export interface SideQuestRepeat {
  every: RepeatPeriod;
  /** Counts the period separately for each value, such as a project slug. */
  scope?: string;
}

export type RepeatPeriod = "1d" | "7d" | "30d";

/** Which repeat-limited quests one user saw, so each shows once per period. */
export interface TipHistory {
  /** The keys in `keys` that this user saw within their period. */
  seen(keys: string[]): Promise<Set<string>>;
  record(key: string, everySeconds: number): Promise<void>;
}

export interface SideQuestSession extends ToolSession {
  /** Unset where nothing can store history, so repeat-limited quests never show. */
  tipHistory?: TipHistory | undefined;
}

/** Why a detected quest isn't in the response. */
type HiddenState = "suppressed" | "no_history" | "history_error";

export type SideQuestDetector<Input> = (
  input: Input,
) => SideQuestCandidate | null;

const MAX_SIDE_QUESTS = 3;
const MAX_NEXT = 2;
export const MAX_DETAILS = 3;
const TIP_HISTORY_TIMEOUT_MS = 500;

export const sideQuestsSchema = z
  .array(
    z.object({
      id: z.string(),
      tip: z.string(),
      next: z
        .array(
          z.object({
            tool: z.string(),
            args: z.record(z.string(), z.unknown()),
          }),
        )
        .optional(),
      docs: z.string().optional(),
      details: z.array(z.string()).optional(),
    }),
  )
  .optional()
  .describe(
    "Optional setup fixes and follow-ups, most useful first. Not needed for the current task.",
  );

/**
 * Runs the detectors and returns their quests ranked and capped, keeping only
 * `next` calls the session can make and dropping empty fields. A quest with
 * `repeat` shows only if this user hasn't seen it within its period. Returns
 * undefined when there are none, so the response omits the key.
 */
export async function buildSideQuests<Input>(
  input: Input,
  detectors: readonly SideQuestDetector<Input>[],
  session: SideQuestSession,
  max = MAX_SIDE_QUESTS,
): Promise<SideQuest[] | undefined> {
  const ranked = detectors
    .flatMap((detect) => {
      const candidate = detect(input);
      return candidate ? [candidate] : [];
    })
    // Array.prototype.sort is stable, so ties keep detector order
    .sort((a, b) => a.rank - b.rank);
  const hidden = await getHiddenQuests(ranked, session.tipHistory);
  const visible = ranked.filter(({ id }) => !hidden.has(id));
  recordSideQuests(
    visible.map(({ id }) => id),
    max,
    hidden,
  );
  const shown = visible.slice(0, max);
  await recordRepeats(shown, session.tipHistory);
  const quests = shown.map(({ id, tip, next, docs, details }) => {
    const calls = (next ?? [])
      .filter(({ tool }) => getToolCallRoute(tool, session) !== null)
      .slice(0, MAX_NEXT);
    const lines = (details ?? []).slice(0, MAX_DETAILS);
    return {
      id,
      tip,
      ...(calls.length > 0 && { next: calls }),
      ...(docs && { docs }),
      ...(lines.length > 0 && { details: lines }),
    };
  });
  return quests.length > 0 ? quests : undefined;
}

/**
 * The repeat-limited quests to leave out. When the history can't be read, they
 * all stay out, so a slow or failing store never repeats a tip.
 */
async function getHiddenQuests(
  candidates: SideQuestCandidate[],
  history: TipHistory | undefined,
): Promise<Map<string, HiddenState>> {
  const keys = new Map(
    candidates.flatMap((candidate) =>
      candidate.repeat ? [[candidate.id, historyKey(candidate)] as const] : [],
    ),
  );
  if (keys.size === 0) {
    return new Map();
  }
  const hideAll = (state: HiddenState) =>
    new Map([...keys.keys()].map((id) => [id, state]));
  if (!history) {
    return hideAll("no_history");
  }
  let seen: Set<string>;
  try {
    seen = await withTimeout(
      history.seen([...keys.values()]),
      TIP_HISTORY_TIMEOUT_MS,
    );
  } catch (error) {
    logWarn("Couldn't read side quest history", {
      loggerScope: ["side-quests"],
      extra: { keys: [...keys.values()], error: String(error) },
    });
    return hideAll("history_error");
  }
  return new Map(
    [...keys]
      .filter(([, key]) => seen.has(key))
      .map(([id]) => [id, "suppressed"]),
  );
}

function historyKey({ id, repeat }: SideQuestCandidate): string {
  return repeat?.scope ? `${id}:${repeat.scope}` : id;
}

async function recordRepeats(
  shown: SideQuestCandidate[],
  history: TipHistory | undefined,
) {
  if (!history) {
    return;
  }
  await Promise.all(
    shown.flatMap((candidate) => {
      if (!candidate.repeat) {
        return [];
      }
      const key = historyKey(candidate);
      return [
        history
          .record(key, periodToSeconds(candidate.repeat.every))
          .catch((error: unknown) => logRecordError(key, error)),
      ];
    }),
  );
}

function logRecordError(key: string, error: unknown) {
  logWarn("Couldn't record side quest history", {
    loggerScope: ["side-quests"],
    extra: { key, error: String(error) },
  });
}

export function periodToSeconds(period: RepeatPeriod): number {
  return Number(period.slice(0, -1)) * 86_400;
}

/**
 * A history for one tool call that holds its writes until `commit`, so a tip
 * counts as seen only once the call's result is ready.
 */
export function deferTipHistory(history: TipHistory) {
  const pending: [key: string, everySeconds: number][] = [];
  const deferred: TipHistory = {
    seen: (keys) => history.seen(keys),
    async record(key, everySeconds) {
      pending.push([key, everySeconds]);
    },
  };
  return {
    history: deferred,
    commit() {
      for (const [key, everySeconds] of pending.splice(0)) {
        history
          .record(key, everySeconds)
          .catch((error: unknown) => logRecordError(key, error));
      }
    },
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Records the quests that would have been shown, for a caller that holds them
 * back as an experiment's control group.
 */
export function recordHeldOutSideQuests<Input>(
  input: Input,
  detectors: readonly SideQuestDetector<Input>[],
) {
  const ids = detectors.flatMap((detect) => detect(input)?.id ?? []);
  getActiveSpan()?.setAttributes({
    "app.side_quests.detected": ids.length,
    "app.side_quests.shown": 0,
    ...Object.fromEntries(
      ids.map((id) => [`app.side_quest.${id}`, "held_out"]),
    ),
  });
  for (const id of ids) {
    metrics.count("app.side_quest.held_out", 1, {
      attributes: { "side_quest.id": id },
    });
  }
}

/**
 * Sets `app.side_quest.<id>` to each detected quest's state, plus a metric per
 * shown or hidden quest that trace sampling doesn't drop. Analytics query these ids.
 */
function recordSideQuests(
  ids: string[],
  max: number,
  hidden: ReadonlyMap<string, HiddenState>,
) {
  const shown = ids.slice(0, max);
  const attributes: Record<string, string | number> = {
    "app.side_quests.detected": ids.length + hidden.size,
    "app.side_quests.shown": shown.length,
  };
  for (const [index, id] of ids.entries()) {
    attributes[`app.side_quest.${id}`] = index < max ? "shown" : "capped";
  }
  for (const [id, state] of hidden) {
    attributes[`app.side_quest.${id}`] = state;
    metrics.count(`app.side_quest.${state}`, 1, {
      attributes: { "side_quest.id": id },
    });
  }
  getActiveSpan()?.setAttributes(attributes);
  for (const id of shown) {
    metrics.count("app.side_quest.shown", 1, {
      attributes: { "side_quest.id": id },
    });
  }
}

/** The `## Concerns Identified` markdown section, or an empty string. */
export function formatSideQuests(quests: SideQuest[] | undefined): string {
  if (!quests) {
    return "";
  }
  let output =
    "## Concerns Identified\n\nOptional; not needed for the current task.\n\n";
  // tips and details are built from constants and quote upstream values with
  // inlineCode, so they need no escaping here
  for (const { tip, next, docs, details } of quests) {
    const calls = next?.length
      ? ` Next: ${next.map(({ tool, args }) => inlineCode(formatToolCall({ toolName: tool, arguments: args }))).join(", ")}.`
      : "";
    output += `- ${tip}${calls}${docs ? ` Docs: ${docs}` : ""}\n`;
    for (const line of details ?? []) {
      output += `  - ${line}\n`;
    }
  }
  return `${output}\n`;
}
