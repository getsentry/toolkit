/**
 * The per-function entries of `MANUAL_API_REQUEST_EXCEPTIONS` only shrink.
 *
 * Those entries let a function call a Sentry API route by hand. A route that
 * has no generated `@sentry/api` operation gets published in getsentry/sentry
 * instead, so the CLI calls the operation from the next `@sentry/api` release.
 * `FROZEN` is the list as it stood when it was frozen. Delete an entry here when
 * its exception goes away; never add one.
 */

import { describe, expect, test } from "vitest";
import { MANUAL_API_REQUEST_EXCEPTIONS } from "../../../lint-rules/cli-oxlint-plugin.js";

const FROZEN: ReadonlyMap<string, readonly string[]> = new Map([
  ["lib/api/users.ts", ["getCurrentUser"]],
  ["lib/api/projects.ts", ["findProjectByDsnKeyOnOldServer"]],
  ["lib/api/replays.ts", ["fetchReplayPage"]],
  ["lib/api/traces.ts", ["getTraceItemAttributeDetails"]],
  ["lib/api/trials.ts", ["getCustomerTrialInfo", "startProductTrial"]],
  [
    "lib/api/preprod-artifacts.ts",
    [
      "downloadBuildArtifact",
      "fetchSnapshotsUploadOptions",
      "openSnapshotArchive",
    ],
  ],
  ["lib/api/issues.ts", ["getSharedIssue"]],
  ["lib/agent-handoff.ts", ["exchangeAgentHandoff"]],
]);

/** `file#function` for every per-function entry. */
function functionEntries(
  exceptions: ReadonlyMap<string, boolean | readonly string[]>,
): string[] {
  return [...exceptions].flatMap(([file, functions]) =>
    typeof functions === "boolean"
      ? []
      : functions.map((fn) => `${file}#${fn}`),
  );
}

describe("MANUAL_API_REQUEST_EXCEPTIONS", () => {
  const current = functionEntries(MANUAL_API_REQUEST_EXCEPTIONS);
  const frozen = functionEntries(FROZEN);

  test("adds no per-function exception", () => {
    // Publish the endpoint in getsentry/sentry and call the generated
    // @sentry/api operation instead of adding an exception.
    expect(current.filter((entry) => !frozen.includes(entry))).toEqual([]);
  });

  test("FROZEN drops each exception that is gone", () => {
    expect(frozen.filter((entry) => !current.includes(entry))).toEqual([]);
  });
});
