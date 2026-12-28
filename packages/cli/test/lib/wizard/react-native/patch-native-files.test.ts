import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addExpoEnvLocal } from "../../../../src/lib/wizard/react-native/expo-env-file.js";
import { patchNativeFiles } from "../../../../src/lib/wizard/react-native/react-native-wizard.js";
import { Sentry } from "../../../../src/lib/wizard/telemetry.js";

const mocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  select: vi.fn(),
}));

// Run as on macOS on every host, so patchXcodeFiles asks whether to run
// `pod install`; the mocked prompt answers no.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, platform: () => "darwin" };
});

vi.mock("@clack/prompts", () => ({
  select: mocks.select,
  isCancel: (value: unknown) => typeof value === "symbol",
  cancel: vi.fn(),
  log: {
    step: vi.fn(),
    info: mocks.info,
    success: vi.fn(),
    warn: mocks.warn,
    warning: mocks.warn,
    error: vi.fn(),
  },
}));

const TOKEN = "sntrys_token";
const DOT_ENV = ".env.sentry-build-plugin";
const IOS_PROPERTIES = "ios/sentry.properties";
const ANDROID_PROPERTIES = "android/sentry.properties";

const saasConfig = {
  authToken: TOKEN,
  org: "org-slug",
  project: "project-slug",
  url: "https://sentry.io/",
};

const selfHostedConfig = { ...saasConfig, url: "https://sentry.example.com/" };

function read(file: string): string {
  return readFileSync(file, "utf-8");
}

function messages(mock: typeof mocks.info): string[] {
  return mock.mock.calls.map(([message]) => String(message));
}

describe("patchNativeFiles", () => {
  const originalCwd = process.cwd();
  let dir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.select.mockResolvedValue(false);
    vi.spyOn(Sentry, "setTag");
    dir = mkdtempSync(join(tmpdir(), "rn-wizard-native-"));
    process.chdir(dir);
    // A committed React Native project: native folders, and a .gitignore
    // that ignores neither.
    mkdirSync("ios");
    mkdirSync("android");
    writeFileSync(".gitignore", "node_modules/\n");
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes the token to a gitignored .env.sentry-build-plugin and keeps it out of sentry.properties", async () => {
    await patchNativeFiles({
      cliConfig: saasConfig,
      sdkVersion: "8.37.0",
      rnVersion: "0.80.0",
      selfHosted: false,
    });

    expect(read(DOT_ENV)).toContain(`SENTRY_AUTH_TOKEN=${TOKEN}`);
    expect(read(".gitignore").split("\n")).toContain(DOT_ENV);
    for (const file of [IOS_PROPERTIES, ANDROID_PROPERTIES]) {
      const contents = read(file);
      expect(contents).toContain("defaults.org=org-slug");
      expect(contents).toContain("defaults.project=project-slug");
      expect(contents).not.toContain("auth.token");
      expect(contents).not.toContain(TOKEN);
      expect(contents).not.toContain("defaults.url");
      expect(read(".gitignore")).not.toContain(file);
    }
    expect(Sentry.setTag).toHaveBeenCalledWith("auth-token-location", DOT_ENV);
    expect(Sentry.setTag).toHaveBeenCalledWith(
      "continue-with-pod-install",
      false,
    );
    const info = messages(mocks.info).find((m) => m.includes(DOT_ENV));
    expect(info).toContain("gitignored");
    expect(info).toContain("SENTRY_AUTH_TOKEN");
    expect(info).toContain("https://org-slug.sentry.io/settings/auth-tokens/");
    expect(messages(mocks.warn).join("\n")).not.toContain("auth token");
  });

  it("adds defaults.url on self-hosted Sentry", async () => {
    await patchNativeFiles({
      cliConfig: selfHostedConfig,
      sdkVersion: "8.37.0",
      rnVersion: "0.80.0",
      selfHosted: true,
    });

    for (const file of [IOS_PROPERTIES, ANDROID_PROPERTIES]) {
      expect(read(file)).toContain("defaults.url=https://sentry.example.com/");
      expect(read(file)).not.toContain("auth.token");
    }
    expect(read(DOT_ENV)).toContain(`SENTRY_AUTH_TOKEN=${TOKEN}`);
  });

  it("moves the token for SDK versions before 8.14.0 that read .env.sentry-build-plugin", async () => {
    await patchNativeFiles({
      cliConfig: saasConfig,
      sdkVersion: "8.13.0",
      rnVersion: "0.80.0",
      selfHosted: false,
    });

    expect(read(DOT_ENV)).toContain(`SENTRY_AUTH_TOKEN=${TOKEN}`);
    expect(read(IOS_PROPERTIES)).not.toContain("auth.token");
    expect(read(ANDROID_PROPERTIES)).not.toContain("auth.token");
  });

  it.each([
    ["6.2.0", "@sentry/react-native@6.2.0"],
    [undefined, "couldn't detect"],
  ])(
    "keeps the token in sentry.properties and warns with SDK version %s",
    async (sdkVersion, reason) => {
      await patchNativeFiles({
        cliConfig: saasConfig,
        sdkVersion,
        rnVersion: "0.80.0",
        selfHosted: false,
      });

      expect(existsSync(DOT_ENV)).toBe(false);
      for (const file of [IOS_PROPERTIES, ANDROID_PROPERTIES]) {
        expect(read(file)).toContain(`auth.token=${TOKEN}`);
        expect(read(file)).toContain("defaults.url=https://sentry.io/");
        expect(read(".gitignore")).not.toContain(file);
      }
      expect(Sentry.setTag).toHaveBeenCalledWith(
        "auth-token-location",
        "sentry.properties",
      );
      const warning = messages(mocks.warn).find((m) =>
        m.includes("hold your auth token"),
      );
      expect(warning).toContain(IOS_PROPERTIES);
      expect(warning).toContain(ANDROID_PROPERTIES);
      expect(warning).toContain(reason);
      expect(warning).toContain("6.3.0");
      expect(warning).toContain("SENTRY_AUTH_TOKEN");
    },
  );

  it("leaves an earlier auth.token line alone and warns about it", async () => {
    const earlier =
      "defaults.org=org-slug\ndefaults.project=project-slug\nauth.token=sntrys_old\n";
    writeFileSync(ANDROID_PROPERTIES, earlier);

    await patchNativeFiles({
      cliConfig: saasConfig,
      sdkVersion: "8.37.0",
      rnVersion: "0.80.0",
      selfHosted: false,
    });

    expect(read(ANDROID_PROPERTIES)).toBe(earlier);
    expect(read(IOS_PROPERTIES)).not.toContain("auth.token");
    const warnings = messages(mocks.warn).filter((m) =>
      m.includes("from an earlier setup"),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(ANDROID_PROPERTIES);
    expect(warnings[0]).toContain("rotate the token");
  });

  it("warns that .env.sentry-build-plugin holds the placeholder token", async () => {
    await patchNativeFiles({
      cliConfig: { ...saasConfig, authToken: "_YOUR_SENTRY_AUTH_TOKEN_" },
      sdkVersion: "8.37.0",
      rnVersion: "0.80.0",
      selfHosted: false,
    });

    expect(read(DOT_ENV)).toContain(
      "SENTRY_AUTH_TOKEN=_YOUR_SENTRY_AUTH_TOKEN_",
    );
    expect(Sentry.setTag).toHaveBeenCalledWith("auth-token-placeholder", true);
    const warning = messages(mocks.warn).find((m) =>
      m.includes("placeholder auth token"),
    );
    expect(warning).toContain(DOT_ENV);
    expect(warning).toContain("Release builds fail at the Sentry upload");
    expect(warning).toContain(
      "https://org-slug.sentry.io/settings/auth-tokens/",
    );
    expect(
      messages(mocks.info).some((m) => m.includes("put the auth token")),
    ).toBe(false);
  });

  it("does not warn about the placeholder when .env.sentry-build-plugin keeps a real token", async () => {
    writeFileSync(DOT_ENV, "SENTRY_AUTH_TOKEN=sntrys_existing\n");

    await patchNativeFiles({
      cliConfig: { ...saasConfig, authToken: "_YOUR_SENTRY_AUTH_TOKEN_" },
      sdkVersion: "8.37.0",
      rnVersion: "0.80.0",
      selfHosted: false,
    });

    expect(read(DOT_ENV)).toBe("SENTRY_AUTH_TOKEN=sntrys_existing\n");
    expect(Sentry.setTag).toHaveBeenCalledWith("auth-token-placeholder", false);
    expect(messages(mocks.warn).join("\n")).not.toContain("placeholder");
  });

  it("keeps Expo's .env.local token next to .env.sentry-build-plugin", async () => {
    // Expo projects with committed native folders run both steps.
    await addExpoEnvLocal(saasConfig);
    await patchNativeFiles({
      cliConfig: saasConfig,
      sdkVersion: "8.37.0",
      rnVersion: "0.80.0",
      selfHosted: false,
    });

    expect(read(".env.local")).toBe(
      `#DO NOT COMMIT THIS\nSENTRY_AUTH_TOKEN=${TOKEN}\n`,
    );
    const gitignore = read(".gitignore").split("\n");
    expect(gitignore).toContain(".env.local");
    expect(gitignore).toContain(DOT_ENV);
    expect(read(DOT_ENV)).toContain(`SENTRY_AUTH_TOKEN=${TOKEN}`);
  });
});
