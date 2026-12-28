import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findFilesWithExtension,
  findFilesWithName,
} from "../../../../src/lib/wizard/utils/files.js";

describe("wizard file search", () => {
  let dir: string;

  function touch(relativePath: string): void {
    mkdirSync(join(dir, dirname(relativePath)), { recursive: true });
    writeFileSync(join(dir, relativePath), "");
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wizard-files-"));
    // An app project next to CocoaPods' project, as in an iOS app folder.
    touch("App.xcodeproj/project.pbxproj");
    touch("App.xcodeproj/xcshareddata/xcschemes/App.xcscheme");
    touch("Pods/Pods.xcodeproj/project.pbxproj");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("finds files in subdirectories by default", () => {
    expect(findFilesWithExtension(dir, ".xcscheme")).toEqual([
      join(dir, "App.xcodeproj", "xcshareddata", "xcschemes", "App.xcscheme"),
    ]);
    expect(findFilesWithName(dir, "project.pbxproj").sort()).toEqual([
      join(dir, "App.xcodeproj", "project.pbxproj"),
      join(dir, "Pods", "Pods.xcodeproj", "project.pbxproj"),
    ]);
  });

  it("matches any of several extensions", () => {
    touch("android/build.gradle");
    touch("android/app/build.gradle.kts");

    expect(
      findFilesWithExtension(join(dir, "android"), [
        ".gradle",
        ".gradle.kts",
      ]).sort(),
    ).toEqual([
      join(dir, "android", "app", "build.gradle.kts"),
      join(dir, "android", "build.gradle"),
    ]);
  });

  it("matches bundle directories only in the top folder when not recursive", () => {
    expect(
      findFilesWithExtension(dir, ".xcodeproj", { recursive: false }),
    ).toEqual([join(dir, "App.xcodeproj")]);
  });

  it("returns nothing for a missing directory", () => {
    expect(
      findFilesWithExtension(join(dir, "missing"), ".xcodeproj", {
        recursive: false,
      }),
    ).toEqual([]);
  });
});
