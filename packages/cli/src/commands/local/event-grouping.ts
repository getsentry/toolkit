/**
 * Which error events of a Local session are the same issue. This is Local's
 * own grouping: it takes its order from Sentry's (fingerprint, stack trace,
 * message), but none of its enhancement rules, so the two can differ.
 */

import { summarizeEvent } from "../../lib/formatters/local.js";
import { record, text } from "./payload-values.js";
import {
  exceptionValues,
  exceptionValueText,
  frameFile,
} from "./exception-values.js";
import { messageText } from "./hosted-event.js";

/**
 * Parts of a text that differ between occurrences of one problem. Each match
 * is replaced whole, so earlier patterns come before ones that match a part
 * of them.
 */
const VARIABLE_PARTS_RE = new RegExp(
  [
    // URLs and email addresses
    String.raw`\b[a-z][a-z\d+.-]{0,32}://[^\s'"<>]+`,
    String.raw`[\w.+-]+@[\w-]+(?:\.[\w-]+)+`,
    // UUIDs, 0x addresses, and hashes: eight hex digits, one a decimal digit
    String.raw`\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b`,
    String.raw`\b0x[\da-f]+\b`,
    String.raw`\b(?=[a-f]*\d)[\da-f]{8,}\b`,
    // Numbers, and what numbers make: dates, times, IP addresses, versions,
    // and values with a unit, such as `250ms`
    String.raw`(?<![a-z\d])\d+(?:[-:.,t]\d+)*(?:z|ms|s|kb|mb|gb)?(?![a-z\d])`,
  ].join("|"),
  "gi",
);

/** `text` without what varies between occurrences. */
function withoutVariableParts(value: string): string {
  return value.replace(VARIABLE_PARTS_RE, "<*>").trim();
}

/**
 * A stack frame as `module or file` and function. No line number, so an edit
 * to the file keeps the issue; and no URL origin, query, or build hash, which
 * a dev server changes on each rebuild.
 */
function frameKey(frame: Record<string, unknown>): string {
  const file = frameFile(frame)
    ?.replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, "")
    .replace(/[?#].*$/, "");
  const source = text(frame["module"]) ?? file ?? "";
  return withoutVariableParts(`${source} ${text(frame["function"]) ?? ""}`);
}

/** What groups an event without a fingerprint, or `{{ default }}` in one. */
function defaultKey(payload: Record<string, unknown>): string[] {
  const exceptions = exceptionValues(payload["exception"]).map(record);
  if (exceptions.length === 0 || summarizeEvent(payload).kind === "message") {
    const { message: template, params } = record(payload["logentry"]);
    // Without parameters, the "template" is the finished text, as with a
    // Python f-string.
    const isTemplate = Object.keys(params ?? {}).length > 0;
    return [
      "message",
      (isTemplate && text(template)) ||
        withoutVariableParts(messageText(payload) ?? ""),
    ];
  }

  const types = exceptions.map(({ type }) => text(type) ?? "");
  const frames = exceptions.flatMap(({ stacktrace }) => {
    const values = record(stacktrace)["frames"];
    return Array.isArray(values) ? values.map(record) : [];
  });
  if (frames.length === 0) {
    const values = exceptions.map(({ value }) =>
      withoutVariableParts(exceptionValueText(value) ?? ""),
    );
    return ["exception", ...types, ...values];
  }
  const inApp = frames.filter((frame) => frame["in_app"] === true);
  const keys = (inApp.length > 0 ? inApp : frames).map(frameKey);
  // A recursive call repeats its frame as often as it happened to recurse.
  const unrepeated = keys.filter((key, index) => key !== keys[index - 1]);
  return ["stacktrace", ...types, ...unrepeated];
}

const DEFAULT_FINGERPRINT_RE = /^\{\{\s*default\s*\}\}$/;

/**
 * The key that events of one issue share, from an SDK's error or message
 * event: its `fingerprint`; else its exception types and in-app frames (all
 * frames when none is in-app, and the messages when there are none); else its
 * message.
 */
export function groupingKey(payload: Record<string, unknown>): string {
  const sent = payload["fingerprint"];
  const fingerprint = Array.isArray(sent) && sent.length > 0 ? sent : null;
  return JSON.stringify(
    (fingerprint ?? ["{{ default }}"]).map((part: unknown) =>
      typeof part === "string" && DEFAULT_FINGERPRINT_RE.test(part)
        ? defaultKey(payload)
        : String(part),
    ),
  );
}
