/**
 * `getMainAppFilePath` against the real filesystem, for the layouts of
 * the React Native and Expo templates.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getMainAppFilePath } from "../../../../src/lib/wizard/react-native/javascript.js";

describe("getMainAppFilePath", () => {
  const originalCwd = process.cwd();
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rn-app-file-"));
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  function touch(...files: string[]): void {
    for (const file of files) {
      mkdirSync(join(dir, dirname(file)), { recursive: true });
      writeFileSync(join(dir, file), "");
    }
  }

  it.each([
    ["App.tsx", "bare React Native 0.88 template"],
    ["src/app/_layout.tsx", "Expo SDK 58 template"],
    ["app/_layout.tsx", "older Expo Router"],
    ["src/App.js", "src directory"],
    ["App.jsx", "JSX"],
    ["src/app/_layout.js", "Expo Router in JavaScript"],
  ])("finds %s (%s)", async (file) => {
    touch(file, "package.json", "index.js");

    expect(await getMainAppFilePath()).toBe(join(file));
  });

  it("checks the root first, then src, app, and src/app", async () => {
    touch("src/app/_layout.tsx", "app/_layout.tsx", "src/App.tsx", "App.tsx");
    expect(await getMainAppFilePath()).toBe("App.tsx");

    rmSync(join(dir, "App.tsx"));
    expect(await getMainAppFilePath()).toBe(join("src/App.tsx"));

    rmSync(join(dir, "src/App.tsx"));
    expect(await getMainAppFilePath()).toBe(join("app/_layout.tsx"));
  });

  it("ignores App files elsewhere, and a directory named App.tsx", async () => {
    touch("node_modules/x/App.js", "lib/App.js", "App.ts.bak");
    mkdirSync(join(dir, "App.tsx"));

    expect(await getMainAppFilePath()).toBeUndefined();
  });
});
