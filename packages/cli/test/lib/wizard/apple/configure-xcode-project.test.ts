import { mkdtempSync, copyFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { log } from "@clack/prompts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PBXShellScriptBuildPhase } from "xcode";
import { configureXcodeProject } from "../../../../src/lib/wizard/apple/configure-xcode-project.js";
import {
  getRunScriptTemplate,
  isSentryUploadScript,
  scriptInputPath,
} from "../../../../src/lib/wizard/apple/templates.js";
import { XcodeProject } from "../../../../src/lib/wizard/apple/xcode-manager.js";
import type { SentryProjectData } from "../../../../src/lib/wizard/utils/types.js";

vi.mock("@clack/prompts", () => ({
  log: {
    info: vi.fn(),
    success: vi.fn(),
    step: vi.fn(),
  },
}));

const fixturePath = path.resolve(
  __dirname,
  "../../../fixtures/wizard/apple/spm-swiftui-single-target/Project.xcodeproj/project.pbxproj",
);

const projectData: SentryProjectData = {
  id: "1234567890",
  slug: "project",
  organization: { id: "1234567890", name: "Sentry", slug: "sentry" },
  keys: [{ dsn: { public: "https://sentry.io/1234567890" } }],
};

const alreadyHasMessage =
  'Target "Project" already has the Sentry upload script';
const updatedMessage =
  'Updated existing Sentry upload script for "Project" build phase';

/** The upload script of an older wizard, which ran `sentry-cli` itself. */
const olderSentryCliScript = `if which sentry-cli >/dev/null; then
export SENTRY_ORG=sentry
export SENTRY_PROJECT=project
ERROR=$(sentry-cli debug-files upload "$DWARF_DSYM_FOLDER_PATH" 2>&1 >/dev/null)
if [ ! $? -eq 0 ]; then
echo "warning: sentry-cli - $ERROR"
fi
else
echo "warning: sentry-cli not installed, download from https://github.com/getsentry/sentry-cli/releases"
fi
`;

function configure(pbxprojPath: string): void {
  configureXcodeProject({
    xcProject: new XcodeProject(pbxprojPath),
    project: projectData,
    target: "Project",
  });
}

function findSentryUploadPhase(
  xcodeProject: XcodeProject,
): PBXShellScriptBuildPhase {
  const phase = Object.values(
    xcodeProject.objects.PBXShellScriptBuildPhase ?? {},
  ).find((candidate): candidate is PBXShellScriptBuildPhase => {
    return (
      typeof candidate === "object" &&
      candidate.shellScript !== undefined &&
      isSentryUploadScript(candidate.shellScript)
    );
  });
  if (!phase) {
    throw new Error("Sentry upload build phase not found");
  }
  return phase;
}

/** `value` quoted the way `project.pbxproj` stores a string. */
function quotePbx(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

describe("configureXcodeProject", () => {
  let pbxprojPath: string;

  beforeEach(() => {
    vi.clearAllMocks();
    const tempDir = mkdtempSync(path.join(tmpdir(), "configure-xcode-project"));
    pbxprojPath = path.join(tempDir, "project.pbxproj");
    copyFileSync(fixturePath, pbxprojPath);
  });

  it("changes nothing on a second run and says the target already has the upload script", () => {
    // -- Arrange --
    configure(pbxprojPath);
    const afterFirstRun = readFileSync(pbxprojPath, "utf8");
    vi.mocked(log.step).mockClear();

    // -- Act --
    configure(pbxprojPath);

    // -- Assert --
    expect(readFileSync(pbxprojPath, "utf8")).toBe(afterFirstRun);
    expect(log.step).toHaveBeenCalledWith(alreadyHasMessage);
    expect(log.step).not.toHaveBeenCalledWith(updatedMessage);
  });

  it("updates an older Sentry upload build phase", () => {
    // -- Arrange --
    configure(pbxprojPath);
    const olderProject = new XcodeProject(pbxprojPath);
    const olderPhase = findSentryUploadPhase(olderProject);
    olderPhase.shellScript = quotePbx(olderSentryCliScript);
    olderPhase.inputPaths = [];
    olderProject.write();
    vi.mocked(log.step).mockClear();

    // -- Act --
    configure(pbxprojPath);

    // -- Assert --
    expect(log.step).toHaveBeenCalledWith(updatedMessage);
    expect(log.step).not.toHaveBeenCalledWith(alreadyHasMessage);
    const updatedPhase = findSentryUploadPhase(new XcodeProject(pbxprojPath));
    expect(updatedPhase.shellScript).toBe(
      quotePbx(getRunScriptTemplate("sentry", "project", true)),
    );
    expect(updatedPhase.inputPaths).toEqual([scriptInputPath]);
  });
});
