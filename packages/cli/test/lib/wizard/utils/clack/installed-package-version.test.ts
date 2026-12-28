import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getInstalledPackageVersion } from "../../../../../src/lib/wizard/utils/clack/index.js";

describe("getInstalledPackageVersion", () => {
  const originalCwd = process.cwd();
  let rootDir: string;

  function writePackage(nodeModulesParent: string, content: string): void {
    const packageDir = path.join(nodeModulesParent, "node_modules", "next");
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(path.join(packageDir, "package.json"), content);
  }

  function useProject(...segments: string[]): string {
    const projectDir = path.join(rootDir, ...segments);
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      path.join(projectDir, "package.json"),
      JSON.stringify({ dependencies: { next: "latest" } }),
    );
    process.chdir(projectDir);
    return projectDir;
  }

  beforeEach(() => {
    rootDir = mkdtempSync(path.join(tmpdir(), "installed-package-version-"));
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(rootDir, { recursive: true });
  });

  it("returns the version in the project's node_modules", () => {
    const projectDir = useProject("app");
    writePackage(projectDir, JSON.stringify({ version: "16.4.5" }));

    expect(getInstalledPackageVersion("next")).toBe("16.4.5");
  });

  it("returns the version of a package hoisted to a parent node_modules", () => {
    useProject("apps", "web");
    writePackage(rootDir, JSON.stringify({ version: "15.5.2" }));

    expect(getInstalledPackageVersion("next")).toBe("15.5.2");
  });

  it("prefers the project's own node_modules over a hoisted package", () => {
    const projectDir = useProject("apps", "web");
    writePackage(rootDir, JSON.stringify({ version: "14.2.35" }));
    writePackage(projectDir, JSON.stringify({ version: "16.4.5" }));

    expect(getInstalledPackageVersion("next")).toBe("16.4.5");
  });

  it("returns undefined when the package is not installed", () => {
    useProject("app");

    expect(getInstalledPackageVersion("next")).toBeUndefined();
  });

  it.each([
    ["has no version", JSON.stringify({ name: "next" })],
    ["has a version that is not a string", JSON.stringify({ version: 16 })],
    ["is not valid JSON", "{"],
  ])("returns undefined when the package.json %s", (_case, content) => {
    const projectDir = useProject("app");
    writePackage(projectDir, content);

    expect(getInstalledPackageVersion("next")).toBeUndefined();
  });
});
