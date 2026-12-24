/**
 * An SDK's event payload in the shape the Sentry API returns: camelCase
 * frames with numbered source lines, and `entries` for the exception, request,
 * and breadcrumbs. `local event view` draws it, and the API routes of
 * organization `@local` serve it (`sentry-api.ts`).
 */

import { sanitize } from "../../lib/formatters/local.js";
import type { SentryEvent } from "../../types/index.js";
import { isoTimestamp, record, text } from "./event-summary.js";
import {
  exceptionMessage,
  exceptionValues,
  exceptionValueText,
} from "./exception-values.js";

/** A number, or undefined for anything else. */
function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * A string, number, or boolean as text, or undefined for anything else. The
 * hosted formatters expect strings where Relay normalized them; a local SDK
 * can send any JSON there.
 */
function str(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value || undefined;
  }
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : undefined;
}

/** Any value as display text: strings as they are, the rest as JSON. */
function display(value: unknown): string {
  if (value === undefined) {
    return "";
  }
  // Payload values are parsed JSON, so they always serialize back.
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The scalar fields of an object as text, for contexts and the user. */
function scalars(value: unknown): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, field] of Object.entries(record(value))) {
    const fieldText = str(field);
    if (fieldText !== undefined) {
      fields[key] = fieldText;
    }
  }
  return fields;
}

/** Text that can't end a markdown code span it is put in. */
export function codeSafe(value: string): string {
  return sanitize(value).replaceAll("`", "'");
}

/**
 * An SDK stack frame in the hosted API's shape. The SDK sends snake_case
 * fields and source lines as `pre_context`, `context_line` and
 * `post_context`; the hosted frame has camelCase fields and numbered lines.
 */
function hostedFrame(frame: Record<string, unknown>) {
  const lineNo = num(frame["lineno"]);
  const intLine = Number.isInteger(lineNo) ? lineNo : undefined;
  const pre = Array.isArray(frame["pre_context"]) ? frame["pre_context"] : [];
  const post = Array.isArray(frame["post_context"])
    ? frame["post_context"]
    : [];
  const line = frame["context_line"];
  // Lines can only be numbered when the frame's line comes after its
  // pre_context lines.
  const context: [number, string][] =
    intLine !== undefined && intLine > pre.length && typeof line === "string"
      ? [...pre, line, ...post].map((code, index) => [
          intLine - pre.length + index,
          display(code),
        ])
      : [];
  return {
    filename: str(frame["filename"]),
    absPath: str(frame["abs_path"]),
    module: str(frame["module"]),
    package: str(frame["package"]),
    platform: str(frame["platform"]),
    function: str(frame["function"]) ?? str(frame["symbol"]),
    lineNo: intLine,
    colNo: num(frame["colno"]),
    inApp: frame["in_app"] === true,
    context: context.length > 0 ? context : undefined,
    vars:
      frame["vars"] && typeof frame["vars"] === "object"
        ? Object.fromEntries(
            Object.entries(record(frame["vars"])).map(([key, value]) => [
              key,
              display(value),
            ]),
          )
        : undefined,
    instructionAddr: str(frame["instruction_addr"]),
  };
}

/** The SDK's `values` list of an interface such as `breadcrumbs`, or its array form. */
function interfaceValues(value: unknown): Record<string, unknown>[] {
  return exceptionValues(value).map(record);
}

/** A stack trace's frames in the hosted shape, or undefined without frames. */
function hostedStacktrace(stacktrace: unknown) {
  const frames = record(stacktrace)["frames"];
  return Array.isArray(frames) && frames.length > 0
    ? { frames: frames.map((frame) => hostedFrame(record(frame))) }
    : undefined;
}

/** Text pairs from an object, or from the array-of-pairs form the protocol allows. */
function pairs(value: unknown): [unknown, unknown][] {
  return Array.isArray(value)
    ? value.flatMap((pair) =>
        Array.isArray(pair) ? [[pair[0], pair[1]] as [unknown, unknown]] : [],
      )
    : Object.entries(record(value));
}

/** Request headers as text pairs. */
function headerPairs(headers: unknown): [string, string][] {
  return pairs(headers).flatMap(([key, value]) => {
    const name = str(key);
    const headerValue = str(value);
    return name && headerValue ? [[name, headerValue] as [string, string]] : [];
  });
}

/** Tags as text pairs. */
export function tagPairs(tags: unknown): { key: string; value: string }[] {
  return pairs(tags).flatMap(([key, value]) => {
    const name = str(key);
    return name && value !== undefined && value !== null
      ? [{ key: codeSafe(name), value: display(value) }]
      : [];
  });
}

/**
 * The full text of a message event: `logentry.formatted`, else its
 * `message`, else a top-level `message` string or object.
 */
export function messageText(
  payload: Record<string, unknown>,
): string | undefined {
  const logentry = record(payload["logentry"]);
  const message = payload["message"];
  return (
    text(logentry["formatted"]) ??
    text(logentry["message"]) ??
    text(message) ??
    text(record(message)["formatted"]) ??
    text(record(message)["message"])
  );
}

/**
 * An SDK error or message event in the hosted API's shape, so
 * `formatEventDetails` draws it like the hosted `event view`.
 */
export function hostedEvent(
  payload: Record<string, unknown>,
  view: { readonly eventId: string; readonly receivedAt?: string | undefined },
  message: string | undefined,
): SentryEvent {
  const entries: unknown[] = [];
  const request = record(payload["request"]);
  const url = str(request["url"]);
  if (url) {
    entries.push({
      type: "request",
      data: {
        url,
        method: str(request["method"]),
        headers: headerPairs(request["headers"]),
      },
    });
  }
  const exceptions = exceptionValues(payload["exception"]).map(record);
  const values = exceptions.map((exception) => {
    const type = str(exception["type"]);
    const value = exceptionValueText(exception["value"]);
    const mechanism = exception["mechanism"];
    return {
      type,
      value: value && exceptionMessage(type, value),
      module: str(exception["module"]),
      mechanism:
        mechanism && typeof mechanism === "object"
          ? { ...scalars(mechanism), handled: record(mechanism)["handled"] }
          : undefined,
      stacktrace: hostedStacktrace(exception["stacktrace"]),
    };
  });
  // A message with attach_stacktrace has its stack on the event or on a
  // thread instead.
  const messageStack =
    values.length > 0
      ? undefined
      : (hostedStacktrace(payload["stacktrace"]) ??
        interfaceValues(payload["threads"])
          .map((thread) => hostedStacktrace(thread["stacktrace"]))
          .find(Boolean));
  if (messageStack) {
    values.push({
      type: "Message",
      value: message?.split("\n")[0],
      module: undefined,
      mechanism: undefined,
      stacktrace: messageStack,
    });
  }
  if (values.length > 0) {
    entries.push({ type: "exception", data: { values } });
  }
  const breadcrumbs = interfaceValues(payload["breadcrumbs"]);
  if (breadcrumbs.length > 0) {
    entries.push({
      type: "breadcrumbs",
      data: {
        values: breadcrumbs.map((crumb) => ({
          type: str(crumb["type"]),
          category: str(crumb["category"]),
          level: str(crumb["level"]),
          message:
            crumb["message"] === undefined || crumb["message"] === null
              ? undefined
              : display(crumb["message"]),
          data: scalars(crumb["data"]),
          timestamp: isoTimestamp(crumb["timestamp"]),
        })),
      },
    });
  }
  const sdk = record(payload["sdk"]);
  const sdkName = str(sdk["name"]);
  const release = str(payload["release"]);
  const user = payload["user"];
  return {
    eventID: codeSafe(view.eventId),
    dateReceived: view.receivedAt,
    platform: str(payload["platform"]),
    contexts: Object.fromEntries(
      Object.entries(record(payload["contexts"])).map(([name, context]) => [
        name,
        scalars(context),
      ]),
    ),
    user:
      user && typeof user === "object"
        ? { ...scalars(user), geo: scalars(record(user)["geo"]) }
        : undefined,
    sdk: sdkName
      ? { name: codeSafe(sdkName), version: str(sdk["version"]) }
      : undefined,
    release: release ? { version: release, shortVersion: release } : null,
    tags: tagPairs(payload["tags"]),
    entries,
  } as SentryEvent;
}
