/**
 * `DEPENDENT_FLAG_EXCEPTIONS` only shrinks, and no comment turns off a rule
 * that has no other exceptions.
 *
 * Each entry lets a file keep code that a rule otherwise rejects. Fix a new
 * case instead, as the rule's message says. The `FROZEN` list is the list as
 * it stood when it was frozen. Delete an entry here when its exception goes
 * away; never add one.
 */

import { globSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { DEPENDENT_FLAG_EXCEPTIONS } from "../../../lint-rules/cli-oxlint-plugin.js";

/** `file#--flag` for every flag a file may make required. */
const FROZEN_DEPENDENT_FLAGS = ["lib/envelope/checkin-builder.ts#--schedule"];

const dependentFlags = [...DEPENDENT_FLAG_EXCEPTIONS].flatMap(([file, flags]) =>
  flags.map((flag) => `${file}#${flag}`),
);

describe("DEPENDENT_FLAG_EXCEPTIONS", () => {
  test("adds no exception", () => {
    expect(
      dependentFlags.filter((entry) => !FROZEN_DEPENDENT_FLAGS.includes(entry)),
    ).toEqual([]);
  });

  test("the frozen list drops each exception that is gone", () => {
    expect(
      FROZEN_DEPENDENT_FLAGS.filter((entry) => !dependentFlags.includes(entry)),
    ).toEqual([]);
  });
});

/** A comment that turns off a rule whose exceptions are frozen, or have none. */
const DISABLED_RULE_RE =
  /oxlint-disable.*sentry-cli\/(?:no-dependent-flags|no-git-host-regex|short-full-description|use-poll-helper)/;

test("no comment turns these rules off", () => {
  const cwd = new URL("../../../src/", import.meta.url);
  const files = globSync("**/*.ts", { cwd });
  expect(files.length).toBeGreaterThan(500);
  expect(
    files.filter((file) =>
      DISABLED_RULE_RE.test(readFileSync(new URL(file, cwd), "utf8")),
    ),
  ).toEqual([]);
});
