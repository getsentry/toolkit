/**
 * Renamed commands keep their old names: the CLI routes them to the new
 * command, and the generated SDK keeps them as deprecated aliases
 * (`RENAMED_COMMANDS` in `script/generate-sdk.ts`).
 */

import { describe, expect, test } from "vitest";
import { routes } from "../../src/app.js";
import { createSDKMethods } from "../../src/sdk.generated.js";

function recordPaths(): {
  paths: string[][];
  sdk: ReturnType<typeof createSDKMethods>;
} {
  const paths: string[][] = [];
  const invoke = ((path: string[]) => {
    paths.push(path);
    return Promise.resolve(undefined);
  }) as Parameters<typeof createSDKMethods>[0];
  return { paths, sdk: createSDKMethods(invoke) };
}

describe("renamed commands in the SDK", () => {
  test("old names run the renamed commands", async () => {
    const { paths, sdk } = recordPaths();

    await sdk.snapshots.diff({ baseDir: "./base", headDir: "./head" });
    await sdk.issue.priority({}, "CLI-G5", "high");
    await sdk.status.show();
    await sdk["debug-files"].check({ path: "a.dSYM" });
    await sdk.codeMappings.upload({ path: "mappings.json" });

    expect(paths).toEqual([
      ["snapshot", "diff"],
      ["issue", "prioritize"],
      ["status", "view"],
      ["debug-file", "check"],
      ["code-mapping", "upload"],
    ]);
  });

  test("old names are the same methods as the new ones", () => {
    const { sdk } = recordPaths();

    expect(sdk.snapshots).toBe(sdk.snapshot);
    expect(sdk.issue.priority).toBe(sdk.issue.prioritize);
    expect(sdk.status.show).toBe(sdk.status.view);
    expect(sdk["debug-files"]).toBe(sdk["debug-file"]);
    expect(sdk.debugFiles).toBe(sdk["debug-file"]);
    expect(sdk["code-mappings"]).toBe(sdk["code-mapping"]);
    expect(sdk.codeMappings).toBe(sdk["code-mapping"]);
  });

  test.each([
    ["issue", "priority", "prioritize"],
    ["status", "show", "view"],
  ])("the CLI routes `%s %s` to `%s`", (group, oldName, newName) => {
    const map = routes.getRoutingTargetForInput(group) as typeof routes;
    expect(map.getRoutingTargetForInput(oldName)).toBe(
      map.getRoutingTargetForInput(newName),
    );
  });
});
