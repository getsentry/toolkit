import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chooseSentryFlutterVersion,
  parseFlutterVersionOutput,
  parsePubspecEnvironment,
} from "../../../../src/lib/wizard/flutter/sdk-requirements.js";
import { execute } from "../../../../src/lib/wizard/utils/bash.js";
import { clack } from "../../../../src/lib/wizard/utils/clack/prompts.js";

vi.mock("../../../../src/lib/wizard/utils/bash.js", () => ({
  execute: vi.fn(),
}));

/** `flutter --version --machine` of a Flutter release, trimmed. */
function flutterVersionJson(flutter: string, dart: string): string {
  return `${JSON.stringify(
    {
      frameworkVersion: flutter,
      channel: "stable",
      dartSdkVersion: dart,
      flutterVersion: flutter,
    },
    null,
    2,
  )}\n`;
}

const FLUTTER_3_41 = flutterVersionJson("3.41.9", "3.11.5");
const FLUTTER_3_50 = flutterVersionJson("3.50.3", "3.14.3");

describe("parseFlutterVersionOutput", () => {
  it("reads the Flutter and Dart versions", () => {
    expect(parseFlutterVersionOutput(FLUTTER_3_41)).toEqual({
      flutter: "3.41.9",
      dart: "3.11.5",
    });
  });

  it("skips a banner printed before the JSON", () => {
    expect(
      parseFlutterVersionOutput(
        `Downloading Dart SDK from Flutter engine...\n${FLUTTER_3_50}`,
      ),
    ).toEqual({ flutter: "3.50.3", dart: "3.14.3" });
  });

  it("reads beta versions", () => {
    expect(
      parseFlutterVersionOutput(
        flutterVersionJson("3.45.0-0.1.pre", "3.13.0 (build 3.13.0-1.0.beta)"),
      ),
    ).toEqual({ flutter: "3.45.0", dart: "3.13.0" });
  });

  it.each([
    ["an untagged source checkout", flutterVersionJson("0.0.0-unknown", "")],
    ["output without JSON", "flutter: command not found\n"],
    ["malformed JSON", "{ frameworkVersion: 3.41.9 }"],
  ])("returns undefined for %s", (_name, stdout) => {
    expect(parseFlutterVersionOutput(stdout)).toBeUndefined();
  });
});

describe("parsePubspecEnvironment", () => {
  it("reads the lowest Dart version a caret constraint allows", () => {
    expect(
      parsePubspecEnvironment("name: app\nenvironment:\n  sdk: ^3.5.0\n"),
    ).toEqual({ flutter: undefined, dart: "3.5.0" });
  });

  it("reads quoted Dart and Flutter ranges", () => {
    expect(
      parsePubspecEnvironment(
        `environment:\n  sdk: ">=3.12.0 <4.0.0" # Dart\n  flutter: '>=3.44.0'\n\ndependencies:\n  flutter:\n    sdk: flutter\n`,
      ),
    ).toEqual({ flutter: "3.44.0", dart: "3.12.0" });
  });

  it("returns undefined without an environment", () => {
    expect(
      parsePubspecEnvironment("name: app\ndependencies:\n  sdk: ^3.5.0\n"),
    ).toBeUndefined();
  });
});

describe("chooseSentryFlutterVersion", () => {
  let projectDir: string;

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), "flutter-sdk-test-"));
    vi.spyOn(clack.log, "info").mockImplementation(() => {});
    vi.spyOn(clack.log, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(projectDir, { recursive: true });
    vi.mocked(execute).mockReset();
    vi.restoreAllMocks();
  });

  function writeAppGradle(name: string, minSdkLine: string): void {
    const dir = path.join(projectDir, "android", "app");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, name),
      `android {\n    defaultConfig {\n        ${minSdkLine}\n        targetSdk = flutter.targetSdkVersion\n    }\n}\n`,
    );
  }

  function choose(pubspec = "name: app\n"): Promise<string> {
    return chooseSentryFlutterVersion({
      projectDir,
      pubspec,
      latestVersionOrAny: "^10.8.0",
    });
  }

  function messages(level: "info" | "warn"): string {
    return vi
      .mocked(clack.log[level])
      .mock.calls.map(([message]) => message)
      .join("\n");
  }

  it("adds 9.x and says why when Flutter is older than 3.44", async () => {
    vi.mocked(execute).mockResolvedValue(FLUTTER_3_41);

    expect(await choose()).toBe("^9.30.2");
    expect(messages("warn")).toContain(
      "requires Flutter 3.44 and Dart 3.12 or newer, but your Flutter is 3.41.9 (Dart 3.11.5)",
    );
    expect(messages("warn")).toContain("sentry_flutter: ^9.30.2");
  });

  it("asks the Flutter SDK, not pubspec.yaml, when flutter runs", async () => {
    vi.mocked(execute).mockResolvedValue(FLUTTER_3_50);

    expect(await choose("environment:\n  sdk: ^3.5.0\n")).toBe("^10.8.0");
    expect(execute).toHaveBeenCalledWith("flutter --version --machine");
  });

  it.each([
    ["sdk: ^3.5.0", "^9.30.2"],
    ["sdk: ^3.14.2", "^10.8.0"],
    ["sdk: ^3.14.2\n  flutter: '>=3.24.0'", "^9.30.2"],
  ])(
    "reads pubspec.yaml's %s when flutter can't run",
    async (environment, version) => {
      vi.mocked(execute).mockRejectedValue(new Error("flutter: not found"));

      expect(await choose(`environment:\n  ${environment}\n`)).toBe(version);
      if (version === "^9.30.2") {
        expect(messages("warn")).toContain("pubspec.yaml allows");
      }
    },
  );

  it("keeps the latest version and notes the requirements when the version is unknown", async () => {
    vi.mocked(execute).mockRejectedValue(new Error("flutter: not found"));

    expect(
      await chooseSentryFlutterVersion({
        projectDir,
        pubspec: "name: app\n",
        latestVersionOrAny: "any",
      }),
    ).toBe("any");
    expect(messages("info")).toContain(
      "Could not determine your Flutter version",
    );
    expect(messages("info")).toContain(
      "requires Flutter 3.44 and Dart 3.12 or newer, and an Android minSdk of 26 or higher",
    );
    expect(messages("warn")).toBe("");
  });

  describe("on Flutter 3.44 or newer", () => {
    beforeEach(() => {
      vi.mocked(execute).mockResolvedValue(FLUTTER_3_50);
    });

    it.each([
      ["build.gradle.kts", "minSdk = 21", "minSdk = 26"],
      ["build.gradle", "minSdkVersion 23", "minSdkVersion 26"],
      ["build.gradle.kts", "minSdkVersion(24)", "minSdkVersion(26)"],
    ])("warns when %s sets %s", async (file, minSdkLine, fix) => {
      writeAppGradle(file, minSdkLine);

      expect(await choose()).toBe("^10.8.0");
      expect(messages("warn")).toContain(
        `android/app/${file} sets ${minSdkLine}, so the Android build will fail`,
      );
      expect(messages("warn")).toContain(fix);
    });

    it("notes the requirement for flutter.minSdkVersion", async () => {
      writeAppGradle("build.gradle.kts", "minSdk = flutter.minSdkVersion");

      expect(await choose()).toBe("^10.8.0");
      expect(messages("warn")).toBe("");
      expect(messages("info")).toContain(
        "android/app/build.gradle.kts uses flutter.minSdkVersion",
      );
      expect(messages("info")).toContain("minSdk = 26");
    });

    it("notes the requirement when minSdk can't be read", async () => {
      writeAppGradle("build.gradle", "// minSdk comes from the root project");

      await choose();
      expect(messages("info")).toContain(
        "Make sure the minSdk in android/app/build.gradle is 26 or higher.",
      );
    });

    it("says nothing when minSdk is 26 or higher", async () => {
      writeAppGradle("build.gradle.kts", "minSdk = 26");

      expect(await choose()).toBe("^10.8.0");
      expect(messages("warn")).toBe("");
      expect(messages("info")).toBe("");
    });

    it("says nothing without an Android app", async () => {
      expect(await choose()).toBe("^10.8.0");
      expect(messages("warn")).toBe("");
      expect(messages("info")).toBe("");
    });
  });
});
