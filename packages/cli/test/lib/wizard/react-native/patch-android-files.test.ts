import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { patchAndroidFiles } from "../../../../src/lib/wizard/react-native/react-native-wizard.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";

const mocks = vi.hoisted(() => ({
  success: vi.fn(),
  warn: vi.fn(),
  failWritesTo: undefined as string | undefined,
}));

vi.mock("@clack/prompts", () => ({
  log: {
    step: vi.fn(),
    info: vi.fn(),
    success: mocks.success,
    warn: mocks.warn,
    warning: mocks.warn,
    error: vi.fn(),
  },
}));

// Fail writes to one file name, so the wizard's own write fails while the
// test can still set up files.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: vi.fn((...args: Parameters<typeof actual.writeFileSync>) => {
      if (basename(String(args[0])) === mocks.failWritesTo) {
        throw new Error("EACCES: permission denied");
      }
      actual.writeFileSync(...args);
    }),
  };
});

const BUILD_GRADLE = `apply plugin: "com.android.application"

android {
    namespace "com.example"
}
`;

const config = {
  authToken: "sntrys_token",
  org: "org-slug",
  project: "project-slug",
  url: "https://sentry.io/",
};

describe("patchAndroidFiles", () => {
  const originalCwd = process.cwd();
  let dir: string;
  let buildGradlePath: string;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Sentry, "setTag");
    dir = mkdtempSync(join(tmpdir(), "rn-wizard-android-"));
    process.chdir(dir);
    mkdirSync(join(dir, "android", "app"), { recursive: true });
    buildGradlePath = join(dir, "android", "app", "build.gradle");
    writeFileSync(buildGradlePath, BUILD_GRADLE);
  });

  afterEach(() => {
    mocks.failWritesTo = undefined;
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports the plugin as added once app/build.gradle is saved", async () => {
    await patchAndroidFiles(config);

    expect(readFileSync(buildGradlePath, "utf-8")).toContain("sentry.gradle");
    expect(Sentry.setTag).toHaveBeenCalledWith(
      "app-build-gradle-status",
      "added-rn-sentry-gradle-plugin",
    );
    const messages = mocks.success.mock.calls.map(([message]) =>
      String(message),
    );
    expect(
      messages.some((m) => m.includes("Added Sentry RN Gradle Plugin")),
    ).toBe(true);
    expect(messages.some((m) => m.includes("saved"))).toBe(true);
  });

  it("warns instead of reporting success when writing app/build.gradle fails", async () => {
    mocks.failWritesTo = "build.gradle";

    await patchAndroidFiles(config);

    expect(readFileSync(buildGradlePath, "utf-8")).toBe(BUILD_GRADLE);
    expect(Sentry.setTag).toHaveBeenCalledWith(
      "app-build-gradle-status",
      "failed-to-write-rn-sentry-gradle-plugin",
    );
    expect(Sentry.setTag).not.toHaveBeenCalledWith(
      "app-build-gradle-status",
      "added-rn-sentry-gradle-plugin",
    );
    const successes = mocks.success.mock.calls.map(([message]) =>
      String(message),
    );
    expect(successes.some((m) => m.includes("Gradle Plugin"))).toBe(false);
    expect(successes.some((m) => m.includes("saved"))).toBe(false);
    expect(
      mocks.warn.mock.calls.some(([message]) =>
        String(message).includes("Could not add Sentry RN Gradle Plugin"),
      ),
    ).toBe(true);
  });
});
