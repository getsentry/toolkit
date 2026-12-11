/**
 * The "Upload Debug Symbols to Sentry" build phase the React Native wizard
 * adds, written to a real Xcode project and read back: it runs the SDK's
 * script through Node resolution (the same script as the SDK's Expo plugin),
 * and the wizard recognizes it on a second run.
 */

import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import xcode from "xcode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addDebugFilesUploadPhaseWithBundledScripts,
  DEBUG_FILES_UPLOAD_SCRIPT,
  findDebugFilesUploadPhase,
  getValidExistingBuildPhases,
  writeXcodeProject,
} from "../../../../src/lib/wizard/react-native/xcode.js";

vi.mock("@clack/prompts", () => ({
  log: { success: vi.fn(), warn: vi.fn() },
}));

const FIXTURE = join(
  import.meta.dirname,
  "../../../fixtures/wizard/apple/xcode-15-compatible-project/Project.xcodeproj/project.pbxproj",
);

/** The script of a build phase as Xcode stores it, unquoted. */
function unquote(shellScript: string): string {
  return shellScript.slice(1, -1).replace(/\\"/g, '"');
}

describe("addDebugFilesUploadPhaseWithBundledScripts", () => {
  let dir: string;
  let projectPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rn-debug-files-phase-"));
    mkdirSync(join(dir, "Project.xcodeproj"));
    projectPath = join(dir, "Project.xcodeproj", "project.pbxproj");
    copyFileSync(FIXTURE, projectPath);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Parse the project file and return its valid build phases. */
  function readPhases() {
    const project = xcode.project(projectPath);
    project.parseSync();
    return { project, phases: getValidExistingBuildPhases(project) };
  }

  it("resolves the SDK's script with Node instead of a fixed node_modules path", () => {
    const { project, phases } = readPhases();
    expect(findDebugFilesUploadPhase(phases)).toBeUndefined();

    addDebugFilesUploadPhaseWithBundledScripts(project, {
      debugFilesUploadPhaseExists: false,
    });
    writeXcodeProject(projectPath, project);

    const phase = findDebugFilesUploadPhase(readPhases().phases);
    expect(phase).toBeDefined();
    const script = unquote(phase?.[1].shellScript ?? "");
    expect(script).toBe(DEBUG_FILES_UPLOAD_SCRIPT);
    expect(script).toContain(
      "require.resolve('@sentry/react-native/package.json')",
    );
    expect(script).not.toContain("../node_modules");
  });
});
