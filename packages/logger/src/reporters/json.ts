/** Newline-delimited JSON, one object per log call, for log collectors. */

import { recordFields } from "../fields.js";
import type { LogStream, Reporter } from "../types.js";

/** Options for {@link jsonReporter} and `logfmtReporter`. */
export type StreamReporterOptions = {
  /** Where lines go. Defaults to `process.stderr`. */
  stream?: LogStream;
};

function safeJsonStringify(fields: Record<string, unknown>): string {
  try {
    return JSON.stringify(fields);
  } catch {
    // Fall back only when fast-path serialization fails (circular attributes or BigInt values).
    const ancestors: unknown[] = [];
    return JSON.stringify(
      fields,
      function (this: unknown, _key, item: unknown) {
        if (typeof item === "bigint") {
          return item.toString();
        }
        if (typeof item === "object" && item !== null) {
          while (ancestors.length > 0 && ancestors.at(-1) !== this) {
            ancestors.pop();
          }
          if (ancestors.includes(item)) {
            return "[Circular]";
          }
          ancestors.push(item);
        }
        return item;
      },
    );
  }
}

/**
 * A reporter that writes each log call as one JSON line:
 *
 * ```json
 * {"time":"2026-01-15T14:28:59.000Z","level":"info","tag":"auth","msg":"Logged in","user":"jane"}
 * ```
 */
export function jsonReporter(options: StreamReporterOptions = {}): Reporter {
  return {
    log(record) {
      const line = safeJsonStringify(recordFields(record));
      (options.stream ?? process.stderr).write(`${line}\n`);
    },
  };
}
