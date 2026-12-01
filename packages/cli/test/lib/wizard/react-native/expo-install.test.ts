/**
 * `canInstallWithExpo` against real project directories: the wizard installs
 * the SDK with `npx expo install` only when the project can resolve `expo`,
 * since `npx expo install` reads the Expo SDK version from it.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canInstallWithExpo } from "../../../../src/lib/wizard/react-native/expo.js";

const EXPO_PROJECT = { dependencies: { expo: "~58.1.0" } };

describe("canInstallWithExpo", () => {
  const originalCwd = process.cwd();
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "rn-expo-install-"));
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(root, { recursive: true, force: true });
  });

  /** Write `package.json` (and `expo` under `node_modules`) and cd there. */
  function project(dir: string, options: { expoInstalledIn?: string }): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify(EXPO_PROJECT));
    if (options.expoInstalledIn) {
      const expoDir = join(options.expoInstalledIn, "node_modules", "expo");
      mkdirSync(expoDir, { recursive: true });
      writeFileSync(
        join(expoDir, "package.json"),
        JSON.stringify({ name: "expo", version: "58.1.0" }),
      );
    }
    process.chdir(dir);
  }

  it("uses Expo when expo is installed", () => {
    project(root, { expoInstalledIn: root });

    expect(canInstallWithExpo(EXPO_PROJECT)).toBe(true);
  });

  it("uses Expo when expo is hoisted to a parent node_modules", () => {
    const app = join(root, "apps", "mobile");
    project(app, { expoInstalledIn: root });

    expect(canInstallWithExpo(EXPO_PROJECT)).toBe(true);
  });

  it("uses the package manager when expo isn't installed yet", () => {
    project(root, {});

    expect(canInstallWithExpo(EXPO_PROJECT)).toBe(false);
  });

  it("uses the package manager without an expo dependency", () => {
    project(root, { expoInstalledIn: root });

    expect(canInstallWithExpo({ dependencies: {} })).toBe(false);
  });
});
