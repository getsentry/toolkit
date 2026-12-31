/**
 * The error that `local run` records when an app crashes and its SDK sent
 * none, such as after `process.exit(1)`, `abort()`, or in an app without an
 * SDK. The app's last lines go in as printed: no stack trace is parsed.
 */

import { isUnhandled } from "./issue-records.js";
import { record } from "./payload-values.js";
import type { TraceLinkEnvelope } from "./trace-links.js";

/** A line that names an error, such as `TypeError: x` or `panic: x`. */
const ERROR_LINE_RE = /(?:error|exception|panic|fatal):\s*\S/i;

/** Whether an SDK sent an error here that can be its report of a crash. */
export function hasCrashError([, items]: TraceLinkEnvelope): boolean {
  return items.some(([{ type }, item]) => {
    const payload = record(item);
    return (
      type === "event" && (payload["level"] === "fatal" || isUnhandled(payload))
    );
  });
}

/**
 * The event for a crash. Its first line says how the app ended and why, by
 * the last line that names an error, or else the last one. The output follows,
 * which also keeps different crashes in different issues.
 */
export function crashEvent(
  ending: string,
  lines: readonly string[],
  timestamp: number,
): Record<string, unknown> {
  const reason = lines.findLast((line) => ERROR_LINE_RE.test(line));
  const summary = [ending, (reason ?? lines.at(-1))?.trim()]
    .filter(Boolean)
    .join(": ");
  return {
    event_id: crypto.randomUUID().replaceAll("-", ""),
    timestamp,
    platform: "other",
    level: "fatal",
    logentry: {
      formatted:
        lines.length > 1 ? `${summary}\n\n${lines.join("\n")}` : summary,
    },
  };
}

/** A {@link crashEvent} for a tail, which shows its output line by line. */
export function crashSummary(
  event: Record<string, unknown>,
): Record<string, unknown> {
  const { formatted } = event["logentry"] as { formatted: string };
  return { ...event, logentry: { formatted: formatted.split("\n", 1)[0] } };
}
