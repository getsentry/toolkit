/**
 * Commands that moved off the top level, such as `proguard` into
 * `debug-files proguard`, keep their old names in the library SDK, so code
 * written against the old names still type-checks and runs.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { createSentrySDK } from "../../src/index.js";

describe("SDK methods of moved commands", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdk-moved-commands-"));
  const mapping = join(dir, "mapping.txt");
  writeFileSync(mapping, "a.b -> c:\n    int d -> e\n");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("the old name runs the command at its new path", async () => {
    const sdk = createSentrySDK();
    const moved = await sdk["debug-files"].proguard.uuid({ path: mapping });
    expect(moved).toBeDefined();
    expect(await sdk.proguard.uuid({ path: mapping })).toEqual(moved);
  });
});
