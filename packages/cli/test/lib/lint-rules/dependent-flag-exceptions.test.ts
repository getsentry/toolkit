/**
 * `DEPENDENT_FLAG_EXCEPTIONS` only shrinks.
 *
 * Each entry lets a file make a flag required by another flag, which the
 * `sentry-cli/no-dependent-flags` rule otherwise rejects. Fix a new case
 * instead: infer the missing value, let the flag imply the other one, or fold
 * it into the other flag's value. `FROZEN` is the list as it stood when it was
 * frozen. Delete an entry here when its exception goes away; never add one.
 */

import { describe, expect, test } from "vitest";
import { DEPENDENT_FLAG_EXCEPTIONS } from "../../../lint-rules/cli-oxlint-plugin.js";

const FROZEN: ReadonlyMap<string, readonly string[]> = new Map([
  ["commands/monitor/run.ts", ["--schedule"]],
  ["lib/envelope/checkin-builder.ts", ["--schedule"]],
  ["commands/explore.ts", ["--metric"]],
]);

/** `file#--flag` for every entry. */
function entries(exceptions: ReadonlyMap<string, readonly string[]>): string[] {
  return [...exceptions].flatMap(([file, flags]) =>
    flags.map((flag) => `${file}#${flag}`),
  );
}

describe("DEPENDENT_FLAG_EXCEPTIONS", () => {
  const current = entries(DEPENDENT_FLAG_EXCEPTIONS);
  const frozen = entries(FROZEN);

  test("adds no exception", () => {
    expect(current.filter((entry) => !frozen.includes(entry))).toEqual([]);
  });

  test("FROZEN drops each exception that is gone", () => {
    expect(frozen.filter((entry) => !current.includes(entry))).toEqual([]);
  });
});
