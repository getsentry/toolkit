/**
 * A failed write of `app/build.gradle` or the Xcode project reports the
 * system error code, such as `EACCES` or `ENOENT`.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Project } from "xcode";
import { reportCliError } from "../../../../src/lib/error-reporting.js";
import { writeAppBuildGradle } from "../../../../src/lib/wizard/react-native/gradle.js";
import { writeXcodeProject } from "../../../../src/lib/wizard/react-native/xcode.js";
import { TEST_TMP_DIR } from "../../../constants.js";

vi.mock("@clack/prompts", () => ({
  log: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

vi.mock("../../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(TEST_TMP_DIR, "write-error-report-"));
});

afterEach(async () => {
  vi.mocked(reportCliError).mockClear();
  await rm(tmpDir, { recursive: true, force: true });
});

describe("React Native wizard write failure report", () => {
  test("tags the error code when app/build.gradle can't be read or written", () => {
    const result = writeAppBuildGradle(join(tmpDir, "build.gradle"), "x");

    expect(result).toBe("failed");
    expect(reportCliError).toHaveBeenCalledWith(expect.any(Error), {
      tags: { "error-code": "ENOENT" },
    });
  });

  test("tags the error code when the Xcode project can't be read or written", () => {
    const project = { writeSync: () => "x" } as unknown as Project;

    writeXcodeProject(join(tmpDir, "project.pbxproj"), project);

    expect(reportCliError).toHaveBeenCalledWith(expect.any(Error), {
      tags: { "error-code": "ENOENT" },
    });
  });
});
