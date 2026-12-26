/** The fields that the JSON and logfmt reporters write, and dotted-key expansion. */

import { LOG_LEVEL_NAMES } from "./levels.js";
import { formatMessage } from "./message.js";
import type {
  LogAttributePrimitive,
  LogAttributeValue,
  LogRecord,
} from "./types.js";

/** Field names the reporters own. Attributes with these names are dropped. */
const BUILT_IN_FIELDS = new Set(["time", "level", "type", "tag", "msg"]);

/** The second {@link isoTime} last formatted, and its text before the milliseconds. */
let cachedSecond = Number.NaN;
let cachedPrefix = "";

/**
 * `date.toISOString()`, formatting each second only once. `toISOString()`
 * costs more than the rest of a JSON line, and log lines mostly share a
 * second.
 */
function isoTime(date: Date): string {
  const time = date.getTime();
  if (!Number.isFinite(time)) {
    return "Invalid Date";
  }
  const second = Math.floor(time / 1000);
  if (second !== cachedSecond) {
    // Drop "mmmZ"; years outside 0000-9999 make the rest longer.
    const prefix = new Date(second * 1000).toISOString().slice(0, -4);
    cachedPrefix = prefix;
    cachedSecond = second;
  }
  const ms = time - second * 1000;
  return `${cachedPrefix}${ms < 10 ? "00" : ms < 100 ? "0" : ""}${ms}Z`;
}

/**
 * A record as an object with ordered fields: `time` (ISO 8601), `level`
 * (`error`, `warn`, `log`, `info`, `debug`, or `trace`), `type` when it differs
 * from the level (such as `success`), `tag` when set, `msg`, and then the
 * record's attributes.
 */
export function recordFields(
  record: LogRecord,
): Record<string, LogAttributeValue> {
  const level = LOG_LEVEL_NAMES[record.level] ?? "info";
  const fields: Record<string, LogAttributeValue> = {
    time: isoTime(record.date),
    level,
  };
  if (record.type !== level) {
    fields["type"] = record.type;
  }
  if (record.tag) {
    fields["tag"] = record.tag;
  }
  fields["msg"] = formatMessage(record.args, { stack: true });
  const { attributes } = record;
  for (const key of Object.keys(attributes)) {
    if (BUILT_IN_FIELDS.has(key)) {
      continue;
    }
    setField(fields, key, attributes[key] as LogAttributeValue);
  }
  return fields;
}

/** Set `target[key]`, as an own field even when `key` is `__proto__`. */
function setField<T>(target: Record<string, T>, key: string, value: T): void {
  if (key === "__proto__") {
    // Assigning `__proto__` would set the prototype instead of a field.
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

/**
 * How many levels of nested objects expand into dotted keys. An object nested
 * deeper is written as {@link TRUNCATED}, which also stops reference cycles.
 */
const MAX_ATTRIBUTE_DEPTH = 5;

/** The value written in place of an object nested too deeply. */
const TRUNCATED = "[Object]";

/**
 * Add `value` to `target` under `key`, expanding objects into dotted keys:
 * `{ http: { status_code: 404 } }` becomes `http.status_code: 404`. Empty
 * objects add nothing.
 */
export function flattenAttribute(
  target: Record<string, LogAttributePrimitive>,
  key: string,
  value: LogAttributeValue,
  depth = 1,
): void {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- JavaScript callers of this published package can pass null, and Object.keys(null) throws.
  if (typeof value !== "object" || value === null) {
    setField(target, key, value);
  } else if (depth > MAX_ATTRIBUTE_DEPTH) {
    setField(target, key, TRUNCATED);
  } else {
    for (const child of Object.keys(value)) {
      flattenAttribute(
        target,
        `${key}.${child}`,
        value[child] as LogAttributeValue,
        depth + 1,
      );
    }
  }
}
