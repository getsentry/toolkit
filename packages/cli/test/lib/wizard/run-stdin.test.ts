/**
 * `runWizard` fails before any change when stdin can't answer its questions
 * (`/dev/null` or closed), except for Apple Snapshots, which has a mode
 * without a terminal.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isatty: vi.fn(),
  fstatSync: vi.fn(),
  runAndroidWizard: vi.fn(),
  runAppleSnapshotsWizard: vi.fn(),
}));

vi.mock("node:tty", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:tty")>()),
  isatty: mocks.isatty,
}));

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  fstatSync: mocks.fstatSync,
}));

vi.mock("../../../src/lib/wizard/android/android-wizard.js", () => ({
  runAndroidWizard: mocks.runAndroidWizard,
}));

vi.mock(
  "../../../src/lib/wizard/apple/snapshots/apple-snapshots-wizard.js",
  () => ({
    runAppleSnapshotsWizard: mocks.runAppleSnapshotsWizard,
  }),
);

import { CliError } from "../../../src/lib/errors.js";
import { runWizard } from "../../../src/lib/wizard/run.js";
import type { WizardOptions } from "../../../src/lib/wizard/utils/types.js";

const wizardOptions = {} as WizardOptions;

/** Make fd 0 look like `/dev/null` (a character device), or a pipe. */
function stdinIs(kind: "dev-null" | "pipe" | "closed"): void {
  mocks.isatty.mockReturnValue(false);
  if (kind === "closed") {
    mocks.fstatSync.mockImplementation(() => {
      throw Object.assign(new Error("EBADF"), { code: "EBADF" });
    });
    return;
  }
  mocks.fstatSync.mockReturnValue({
    isCharacterDevice: () => kind === "dev-null",
  });
}

describe("runWizard without a terminal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fstatSync.mockReset();
  });

  it.each(["dev-null", "closed"] as const)(
    "fails before the wizard starts when stdin is %s",
    async (kind) => {
      stdinIs(kind);

      await expect(
        runWizard({ integration: "android", wizardOptions }),
      ).rejects.toThrow(CliError);
      await expect(
        runWizard({ integration: "android", wizardOptions }),
      ).rejects.toThrow("its input is empty");
      expect(mocks.runAndroidWizard).not.toHaveBeenCalled();
    },
  );

  it("runs the wizard when stdin is a pipe, which may hold answers", async () => {
    stdinIs("pipe");

    await runWizard({ integration: "android", wizardOptions });

    expect(mocks.runAndroidWizard).toHaveBeenCalledOnce();
  });

  it("runs the wizard in a terminal", async () => {
    mocks.isatty.mockReturnValue(true);

    await runWizard({ integration: "android", wizardOptions });

    expect(mocks.runAndroidWizard).toHaveBeenCalledOnce();
    expect(mocks.fstatSync).not.toHaveBeenCalled();
  });

  it("runs Apple Snapshots, which has a mode without a terminal", async () => {
    stdinIs("dev-null");

    await runWizard({ integration: "appleSnapshots", wizardOptions });

    expect(mocks.runAppleSnapshotsWizard).toHaveBeenCalledOnce();
  });
});
