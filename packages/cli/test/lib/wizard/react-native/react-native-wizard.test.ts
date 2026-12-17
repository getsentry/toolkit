import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WizardExitError } from "../../../../src/lib/errors.js";
import {
  confirmFirstSentryException,
  findAppBuildGradle,
  findXcodeProject,
} from "../../../../src/lib/wizard/react-native/react-native-wizard.js";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  isatty: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("node:tty", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:tty")>()),
  isatty: mocks.isatty,
}));

vi.mock("@clack/prompts", () => ({
  confirm: mocks.confirm,
  isCancel: (value: unknown) => typeof value === "symbol",
  cancel: vi.fn(),
  log: { step: vi.fn(), warn: mocks.warn },
}));

describe("confirmFirstSentryException", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isatty.mockReturnValue(true);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  it("exits when the prompt is cancelled", async () => {
    mocks.confirm.mockResolvedValue(Symbol("clack:cancel"));

    await expect(
      confirmFirstSentryException("org-slug", "123"),
    ).rejects.toThrow(WizardExitError);
  });

  it("returns the answer", async () => {
    mocks.confirm.mockResolvedValue(false);

    await expect(confirmFirstSentryException("org-slug", "123")).resolves.toBe(
      false,
    );
    expect(mocks.isatty).toHaveBeenCalledWith(0);
  });

  it("skips the question when stdin is not a terminal", async () => {
    mocks.isatty.mockReturnValue(false);

    await expect(confirmFirstSentryException("org-slug", "123")).resolves.toBe(
      "skipped",
    );
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.stringContaining("Follow-up: Send a test event"),
    );
  });
});

describe("project file discovery", () => {
  const originalCwd = process.cwd();
  let dir: string;

  function touch(relativePath: string, content = ""): void {
    mkdirSync(join(dir, dirname(relativePath)), { recursive: true });
    writeFileSync(join(dir, relativePath), content);
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rn-wizard-files-"));
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("finds the app's Xcode project and skips CocoaPods' one", async () => {
    touch("ios/Pods/Pods.xcodeproj/project.pbxproj");
    touch("ios/MyApp.xcodeproj/project.pbxproj");

    await expect(findXcodeProject()).resolves.toBe(
      join("ios", "MyApp.xcodeproj", "project.pbxproj"),
    );
  });

  it("returns undefined without an ios folder", async () => {
    await expect(findXcodeProject()).resolves.toBeUndefined();
  });

  it("finds app/build.gradle in a gitignored android folder", async () => {
    // Expo prebuild projects commit neither android/ nor ios/.
    touch(".gitignore", "/android\n/ios\n");
    touch("android/app/build.gradle");

    await expect(findAppBuildGradle()).resolves.toBe(
      join("android", "app", "build.gradle"),
    );
  });

  it("skips app/build.gradle files under node_modules", async () => {
    touch("node_modules/some-lib/android/app/build.gradle");

    await expect(findAppBuildGradle()).resolves.toBeUndefined();
  });
});
