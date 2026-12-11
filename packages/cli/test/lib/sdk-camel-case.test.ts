/**
 * Every kebab-case command and group in the SDK also has a camelCase name,
 * so callers can write `sdk.release.setCommits` instead of
 * `sdk.release["set-commits"]`.
 */

import { describe, expect, test } from "vitest";
import { createSentrySDK } from "../../src/index.js";

/** Every `[path, alias]` the SDK should have, found by walking the method tree. */
function kebabNames(node: object, path: string[] = []): [string, string][] {
  const found: [string, string][] = [];
  for (const [name, value] of Object.entries(node)) {
    if (name.includes("-")) {
      found.push([
        [...path, name].join(" "),
        name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()),
      ]);
    }
    if (value && typeof value === "object") {
      found.push(...kebabNames(value, [...path, name]));
    }
  }
  return found;
}

describe("camelCase SDK names", () => {
  const sdk = createSentrySDK();

  test("alias the kebab-case names", () => {
    expect(sdk.debugFiles).toBe(sdk["debug-files"]);
    expect(sdk.release.setCommits).toBe(sdk.release["set-commits"]);
    expect(sdk.debugFiles.printSources).toBe(
      sdk["debug-files"]["print-sources"],
    );
  });

  test("exist for every kebab-case command and group", () => {
    const names = kebabNames(sdk);
    expect(names.length).toBeGreaterThan(0);
    for (const [path, alias] of names) {
      const parts = path.split(" ");
      const name = parts.pop() as string;
      const parent = parts.reduce<Record<string, unknown>>(
        (node, part) => node[part] as Record<string, unknown>,
        sdk as unknown as Record<string, unknown>,
      );
      expect(parent[alias], path).toBe(parent[name]);
    }
  });
});
