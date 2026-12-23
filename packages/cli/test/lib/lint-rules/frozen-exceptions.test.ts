/**
 * The exception lists of the CLI lint rules only shrink.
 *
 * Each entry lets a file keep code that a rule otherwise rejects. Fix a new
 * case instead, as the rule's message says. The `FROZEN` lists are the lists
 * as they stood when they were frozen. Delete an entry here when its exception
 * goes away; never add one.
 */

import { globSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  DEPENDENT_FLAG_EXCEPTIONS,
  LONG_DESCRIPTION_EXCEPTIONS,
  POLL_LOOP_EXCEPTIONS,
} from "../../../lint-rules/cli-oxlint-plugin.js";

/** `file#--flag` for every flag a file may make required. */
const FROZEN_DEPENDENT_FLAGS = ["lib/envelope/checkin-builder.ts#--schedule"];

/** Files whose `fullDescription` may be too long. */
const FROZEN_LONG_DESCRIPTIONS = [
  "dashboard/widget/index.ts",
  "debug-file/upload.ts",
  "event/send.ts",
  "event/view.ts",
  "local/run.ts",
  "monitor/run.ts",
  "release/set-commits.ts",
  "sourcemap/upload.ts",
  "wizard.ts",
];

/** `file#<n>` for every loop a file may sleep in. */
const FROZEN_POLL_LOOPS = [
  "commands/sourcemap/react-native/xcode.ts#1",
  "lib/api/chunk-upload.ts#1",
  "lib/api/dart-symbols.ts#1",
  "lib/api/debug-files.ts#1",
  "lib/api/preprod-artifacts.ts#1",
  "lib/api/preprod-artifacts.ts#2",
  "lib/api/proguard.ts#1",
];

const dependentFlags = [...DEPENDENT_FLAG_EXCEPTIONS].flatMap(([file, flags]) =>
  flags.map((flag) => `${file}#${flag}`),
);
const pollLoops = [...POLL_LOOP_EXCEPTIONS].flatMap(([file, count]) =>
  Array.from({ length: count }, (_, index) => `${file}#${index + 1}`),
);

describe.each([
  ["DEPENDENT_FLAG_EXCEPTIONS", dependentFlags, FROZEN_DEPENDENT_FLAGS],
  [
    "LONG_DESCRIPTION_EXCEPTIONS",
    [...LONG_DESCRIPTION_EXCEPTIONS],
    FROZEN_LONG_DESCRIPTIONS,
  ],
  ["POLL_LOOP_EXCEPTIONS", pollLoops, FROZEN_POLL_LOOPS],
])("%s", (_name, current, frozen) => {
  test("adds no exception", () => {
    expect(current.filter((entry) => !frozen.includes(entry))).toEqual([]);
  });

  test("the frozen list drops each exception that is gone", () => {
    expect(frozen.filter((entry) => !current.includes(entry))).toEqual([]);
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
