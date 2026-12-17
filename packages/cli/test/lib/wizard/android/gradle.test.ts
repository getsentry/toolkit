import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canBypassFilePermissions } from "../../../helpers.js";
import {
  addGradlePlugin,
  getNamespace,
  sdkReadsDataCollection,
  selectAppFile,
} from "../../../../src/lib/wizard/android/gradle.js";
import {
  pluginKts,
  pluginsBlock,
  sourceContext,
  sourceContextKts,
} from "../../../../src/lib/wizard/android/templates.js";
import { execute } from "../../../../src/lib/wizard/utils/bash.js";
import { fetchSdkVersion } from "../../../../src/lib/wizard/utils/release-registry.js";
import {
  clack,
  terminal,
} from "../../../../src/lib/wizard/utils/clack/prompts.js";

vi.mock("../../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/bash.js", () => ({
  execute: vi.fn(),
}));
vi.mock("../../../../src/lib/wizard/utils/release-registry.js", () => ({
  fetchSdkVersion: vi.fn().mockResolvedValue("5.0.0"),
}));

describe("gradle", () => {
  let tmpDir: string;

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.mocked(execute).mockResolvedValue("");
    tmpDir = mkdtempSync(path.join(tmpdir(), "android-gradle-test-"));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true });
    vi.restoreAllMocks();
  });

  function writeGradle(name: string, content: string): string {
    const file = path.join(tmpDir, name);
    writeFileSync(file, content);
    return file;
  }

  describe("selectAppFile", () => {
    const CATALOG = `[versions]
agp = "9.0.0"

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
android-library = { id = "com.android.library", version.ref = "agp" }
`;

    /** The root build script of a new Android Studio project. */
    const ROOT_SCRIPT = `plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
}
`;

    /** Writes the files of a project and returns its build scripts, relative to the root. */
    function writeProject(files: Record<string, string>): string[] {
      for (const [name, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(tmpDir, name)), { recursive: true });
        writeFileSync(path.join(tmpDir, name), content);
      }
      return Object.keys(files).filter((name) => name.includes(".gradle"));
    }

    function mockPrompts() {
      return {
        text: vi
          .spyOn(terminal, "text")
          .mockResolvedValue("custom/build.gradle"),
        select: vi
          .spyOn(clack, "select")
          .mockImplementation(async (opts) => opts.options[1]?.value),
      };
    }

    it.each([
      [
        "Kotlin",
        "app/build.gradle.kts",
        `plugins {\n    alias(libs.plugins.android.application)\n    alias(libs.plugins.kotlin.compose)\n}\n`,
      ],
      [
        "Groovy",
        "app/build.gradle",
        `plugins {\n    alias libs.plugins.android.application\n}\n`,
      ],
    ])(
      "finds a %s app module that applies the plugin by catalog alias",
      async (_label, appScript, content) => {
        const prompts = mockPrompts();
        const files = writeProject({
          "build.gradle.kts": ROOT_SCRIPT,
          "settings.gradle.kts": `include(":app")\n`,
          [appScript]: content,
          "gradle/libs.versions.toml": CATALOG,
        });

        await expect(selectAppFile(files, tmpDir)).resolves.toBe(appScript);
        expect(prompts.text).not.toHaveBeenCalled();
        expect(prompts.select).not.toHaveBeenCalled();
      },
    );

    it("resolves an older camelCase catalog key", async () => {
      const prompts = mockPrompts();
      const files = writeProject({
        "app/build.gradle.kts": `plugins {\n    alias(libs.plugins.androidApplication)\n}\n`,
        "gradle/libs.versions.toml": `[plugins]\nandroidApplication = { id = "com.android.application", version.ref = "agp" }\n`,
      });

      await expect(selectAppFile(files, tmpDir)).resolves.toBe(
        "app/build.gradle.kts",
      );
      expect(prompts.text).not.toHaveBeenCalled();
    });

    it("resolves the table form of a catalog plugin", async () => {
      const prompts = mockPrompts();
      const files = writeProject({
        "app/build.gradle.kts": `plugins {\n    alias(libs.plugins.android.application)\n}\n`,
        "gradle/libs.versions.toml": `[plugins.android-application]\nid = "com.android.application"\nversion.ref = "agp"\n`,
      });

      await expect(selectAppFile(files, tmpDir)).resolves.toBe(
        "app/build.gradle.kts",
      );
      expect(prompts.text).not.toHaveBeenCalled();
    });

    it("doesn't pick a library module that applies its plugin by alias", async () => {
      const prompts = mockPrompts();
      const files = writeProject({
        "build.gradle.kts": ROOT_SCRIPT,
        "app/build.gradle.kts": `plugins {\n    alias(libs.plugins.android.application)\n}\n`,
        "lib/build.gradle.kts": `plugins {\n    alias(libs.plugins.android.library)\n}\n\nandroid {\n    defaultConfig {\n        minSdk = 24\n    }\n}\n`,
        "gradle/libs.versions.toml": CATALOG,
      });

      await expect(selectAppFile(files, tmpDir)).resolves.toBe(
        "app/build.gradle.kts",
      );
      expect(prompts.select).not.toHaveBeenCalled();
    });

    it("ignores a commented-out alias", async () => {
      const prompts = mockPrompts();
      const files = writeProject({
        "lib/build.gradle.kts": `plugins {\n    // alias(libs.plugins.android.application)\n    alias(libs.plugins.android.library)\n}\n`,
        "gradle/libs.versions.toml": CATALOG,
      });

      await expect(selectAppFile(files, tmpDir)).resolves.toBe(
        "custom/build.gradle",
      );
      expect(prompts.text).toHaveBeenCalledOnce();
    });

    it.each([
      [
        "Kotlin",
        "app/build.gradle.kts",
        `plugins {\n    alias(libs.plugins.custom.app)\n}\n\nandroid {\n    defaultConfig {\n        applicationId = "com.example.app"\n        minSdk = 24\n    }\n}\n`,
      ],
      [
        "Groovy",
        "app/build.gradle",
        `plugins {\n    id 'my.convention.app'\n}\n\nandroid {\n    defaultConfig {\n        applicationId "com.example.app"\n    }\n}\n`,
      ],
    ])(
      "falls back to the applicationId of a %s module",
      async (_label, appScript, content) => {
        const prompts = mockPrompts();
        const files = writeProject({
          [appScript]: content,
          "lib/build.gradle.kts": `plugins {\n    id("my.convention.library")\n}\n\nandroid {\n    defaultConfig {\n        testApplicationId = "com.example.lib.test"\n    }\n}\n`,
        });

        await expect(selectAppFile(files, tmpDir)).resolves.toBe(appScript);
        expect(prompts.text).not.toHaveBeenCalled();
        expect(prompts.select).not.toHaveBeenCalled();
      },
    );

    it.each([
      [
        "Kotlin",
        "app/build.gradle.kts",
        `plugins {\n    id("com.android.application")\n}\n`,
      ],
      [
        "Groovy",
        "app/build.gradle",
        `plugins {\n    id 'com.android.application'\n}\n`,
      ],
      [
        "apply plugin",
        "app/build.gradle",
        `apply plugin: 'com.android.application'\n`,
      ],
    ])(
      "still finds a %s module that names the plugin literally",
      async (_label, appScript, content) => {
        const prompts = mockPrompts();
        const files = writeProject({
          "build.gradle": `plugins {\n    id 'com.android.application' version '8.5.0' apply false\n}\n`,
          [appScript]: content,
        });

        await expect(selectAppFile(files, tmpDir)).resolves.toBe(appScript);
        expect(prompts.text).not.toHaveBeenCalled();
      },
    );

    it("asks which app module to use when there are two", async () => {
      const prompts = mockPrompts();
      const files = writeProject({
        "build.gradle.kts": ROOT_SCRIPT,
        "app/build.gradle.kts": `plugins {\n    alias(libs.plugins.android.application)\n}\n`,
        "wear/build.gradle.kts": `plugins {\n    alias(libs.plugins.android.application)\n}\n`,
        "gradle/libs.versions.toml": CATALOG,
      });

      await expect(selectAppFile(files, tmpDir)).resolves.toBe(
        "wear/build.gradle.kts",
      );
      expect(prompts.select).toHaveBeenCalledOnce();
      expect(
        prompts.select.mock.calls[0]?.[0].options.map(
          (option: { label?: string }) => option.label,
        ),
      ).toEqual(["app/build.gradle.kts", "wear/build.gradle.kts"]);
    });

    it("asks for the path when no module is an app", async () => {
      const prompts = mockPrompts();
      const files = writeProject({
        "build.gradle.kts": ROOT_SCRIPT,
        "lib/build.gradle.kts": `plugins {\n    alias(libs.plugins.android.library)\n}\n`,
        "gradle/libs.versions.toml": CATALOG,
      });

      await expect(selectAppFile(files, tmpDir)).resolves.toBe(
        "custom/build.gradle",
      );
      expect(prompts.text).toHaveBeenCalledOnce();
    });
  });

  describe("getNamespace", () => {
    it.each([
      ["Groovy", `android {\n    namespace 'com.example.groovy'\n}`],
      ["Kotlin", `android {\n    namespace = "com.example.groovy"\n}`],
    ])("reads the namespace of a %s script", (_label, content) => {
      const file = writeGradle("build.gradle", content);

      expect(getNamespace(file)).toBe("com.example.groovy");
    });

    it("returns undefined without a namespace", () => {
      const file = writeGradle("build.gradle", "android {}");

      expect(getNamespace(file)).toBeUndefined();
    });
  });

  describe("addGradlePlugin", () => {
    it("adds the plugin to an existing plugins block and a sentry block", async () => {
      const original = `plugins {
    id("com.android.application")
}

android {
    namespace = "com.example"
}
`;
      const file = writeGradle("build.gradle.kts", original);

      await expect(
        addGradlePlugin(file, "my-org", "my-app"),
      ).resolves.toStrictEqual({
        pluginAdded: true,
        gradleCheck: "passed",
        addedVersion: "5.0.0",
      });

      const insertAt = original.indexOf("}");
      expect(readFileSync(file, "utf8")).toBe(
        original.slice(0, insertAt) +
          pluginKts("5.0.0") +
          original.slice(insertAt) +
          sourceContextKts("my-org", "my-app"),
      );
      expect(execute).toHaveBeenCalledWith("./gradlew");
    });

    it("writes and reports the fallback plugin version when the release registry can't be reached", async () => {
      vi.mocked(fetchSdkVersion).mockResolvedValueOnce(undefined);
      const file = writeGradle(
        "build.gradle.kts",
        `plugins {\n    id("com.android.application")\n}\n`,
      );

      await expect(
        addGradlePlugin(file, "my-org", "my-app"),
      ).resolves.toMatchObject({ pluginAdded: true, addedVersion: "6.29.0" });

      expect(readFileSync(file, "utf8")).toContain(
        'id("io.sentry.android.gradle") version "6.29.0"',
      );
    });

    it("verifies with gradlew.bat on Windows", async () => {
      vi.spyOn(process, "platform", "get").mockReturnValue("win32");
      const file = writeGradle(
        "build.gradle.kts",
        `plugins {\n    id("com.android.application")\n}\n`,
      );

      await addGradlePlugin(file, "my-org", "my-app");

      expect(execute).toHaveBeenCalledWith("gradlew.bat");
    });

    it("adds a plugins block after the imports when there is none", async () => {
      const original = `import groovy.json.JsonSlurper

apply plugin: 'com.android.application'
`;
      const file = writeGradle("build.gradle", original);

      await addGradlePlugin(file, "my-org", "my-app");

      const insertAt = original.indexOf("\n") + 1;
      expect(readFileSync(file, "utf8")).toBe(
        original.slice(0, insertAt) +
          pluginsBlock("5.0.0") +
          original.slice(insertAt) +
          sourceContext("my-org", "my-app"),
      );
    });

    it.each([
      "import static org.gradle.api.JavaVersion.VERSION_17",
      "import java.util.*",
      "import com.foo.Bar as Baz",
    ])(
      "adds the plugins block after the whole `%s` line",
      async (importLine) => {
        const original = `${importLine}\n\napply plugin: 'com.android.application'\n`;
        const file = writeGradle("build.gradle", original);

        await addGradlePlugin(file, "my-org", "my-app");

        const insertAt = original.indexOf("\n") + 1;
        expect(readFileSync(file, "utf8")).toBe(
          original.slice(0, insertAt) +
            pluginsBlock("5.0.0") +
            original.slice(insertAt) +
            sourceContext("my-org", "my-app"),
        );
      },
    );

    it("keeps an existing sentry block when the plugin is already there", async () => {
      const original = `plugins {
    id 'io.sentry.android.gradle' version '4.0.0'
}

sentry {
    includeSourceContext = false
}
`;
      const file = writeGradle("build.gradle", original);

      await expect(
        addGradlePlugin(file, "my-org", "my-app"),
      ).resolves.toStrictEqual({
        pluginAdded: true,
        gradleCheck: "skipped",
        addedVersion: undefined,
      });

      expect(readFileSync(file, "utf8")).toBe(original);
      expect(execute).not.toHaveBeenCalled();
    });

    it("reports a failed ./gradlew with the end of its stderr, keeping the edit", async () => {
      const stderr = [
        "FAILURE: Build failed with an exception.",
        "",
        "* What went wrong:",
        ...Array.from({ length: 30 }, (_, i) => `line ${i}`),
        "> Android Gradle plugin requires Java 17 to run. You are currently using Java 11.",
      ].join("\n");
      vi.mocked(execute).mockRejectedValue(
        Object.assign(new Error(`Command failed: ./gradlew\n${stderr}`), {
          stdout: "",
          stderr: `${stderr}\n`,
        }),
      );
      const file = writeGradle(
        "build.gradle",
        `plugins {\n    id 'com.android.application'\n}\n`,
      );

      const result = await addGradlePlugin(file, "my-org", "my-app");

      expect(result).toStrictEqual({
        pluginAdded: true,
        gradleCheck: "failed",
        gradleOutput: stderr.split("\n").slice(-20).join("\n"),
        addedVersion: "5.0.0",
      });
      expect(readFileSync(file, "utf8")).toContain("io.sentry.android.gradle");
    });

    it("falls back to the error message when ./gradlew wrote no stderr", async () => {
      vi.mocked(execute).mockRejectedValue(
        Object.assign(new Error("Command failed: ./gradlew"), {
          stdout: "",
          stderr: "",
        }),
      );
      const file = writeGradle(
        "build.gradle",
        `plugins {\n    id 'com.android.application'\n}\n`,
      );

      await expect(
        addGradlePlugin(file, "my-org", "my-app"),
      ).resolves.toMatchObject({
        gradleCheck: "failed",
        gradleOutput: "Command failed: ./gradlew",
      });
    });

    it.skipIf(canBypassFilePermissions())(
      "does not add the plugin or run ./gradlew when build.gradle can't be written",
      async () => {
        const original = `plugins {\n    id 'com.android.application'\n}\n`;
        const file = writeGradle("build.gradle", original);
        chmodSync(file, 0o444);

        await expect(
          addGradlePlugin(file, "my-org", "my-app"),
        ).resolves.toStrictEqual({
          pluginAdded: false,
          gradleCheck: "skipped",
          addedVersion: undefined,
        });
        expect(readFileSync(file, "utf8")).toBe(original);
        expect(execute).not.toHaveBeenCalled();
      },
    );
  });

  describe("sdkReadsDataCollection", () => {
    const appScript = `plugins {
    id("com.android.application")
    id("io.sentry.android.gradle") version "6.28.0"
}
`;

    function writeCatalog(content: string): void {
      mkdirSync(path.join(tmpDir, "gradle"));
      writeFileSync(path.join(tmpDir, "gradle", "libs.versions.toml"), content);
    }

    /** Whether the SDK reads the keys after the wizard added plugin 6.28.0 to an app with `dependencies`. */
    function readsDataCollection(dependencies: string): Promise<boolean> {
      const file = writeGradle(
        "build.gradle.kts",
        `${appScript}\ndependencies {\n${dependencies}\n}\n`,
      );
      return sdkReadsDataCollection(file, tmpDir, "6.28.0");
    }

    it("is true when the wizard added the plugin and the app declares no SDK", async () => {
      await expect(readsDataCollection("")).resolves.toBe(true);
    });

    it("is false when the project already had the plugin", async () => {
      const file = writeGradle("build.gradle.kts", appScript);

      await expect(
        sdkReadsDataCollection(file, tmpDir, undefined),
      ).resolves.toBe(false);
    });

    it("is false when the added plugin installs an SDK before 8.58.0", async () => {
      const file = writeGradle("build.gradle.kts", appScript);

      await expect(
        sdkReadsDataCollection(file, tmpDir, "6.22.0"),
      ).resolves.toBe(false);
    });

    it.each([
      ["8.40.0", false],
      ["8.58.0", true],
      ["8.60.0", true],
    ])(
      "reads a direct io.sentry:sentry-android:%s dependency",
      async (version, expected) => {
        await expect(
          readsDataCollection(
            `    implementation("io.sentry:sentry-android:${version}")`,
          ),
        ).resolves.toBe(expected);
      },
    );

    it("reads a Groovy sentry-android-core dependency", async () => {
      const file = writeGradle(
        "build.gradle",
        `dependencies {\n    implementation 'io.sentry:sentry-android-core:8.40.0'\n}\n`,
      );

      await expect(
        sdkReadsDataCollection(file, tmpDir, "6.28.0"),
      ).resolves.toBe(false);
    });

    it.each([
      ["8.40.0", false],
      ["8.60.0", true],
    ])(
      "takes the version of a versionless SDK from a sentry-bom %s",
      async (version, expected) => {
        await expect(
          readsDataCollection(
            `    implementation(platform("io.sentry:sentry-bom:${version}"))\n    implementation("io.sentry:sentry-android")`,
          ),
        ).resolves.toBe(expected);
      },
    );

    it.each([
      [
        "a variable",
        '    implementation("io.sentry:sentry-android:$sentryVersion")',
      ],
      [
        "a BOM version from a property",
        '    implementation(platform("io.sentry:sentry-bom:${property("sentryVersion")}"))\n    implementation("io.sentry:sentry-android")',
      ],
      [
        "a versionless SDK without a BOM",
        '    implementation("io.sentry:sentry-android")',
      ],
      [
        "map notation",
        '    implementation(group = "io.sentry", name = "sentry-android", version = "8.60.0")',
      ],
      [
        "a dynamic version",
        '    implementation("io.sentry:sentry-android:8.+")',
      ],
    ])("is false for %s", async (_label, dependencies) => {
      await expect(readsDataCollection(dependencies)).resolves.toBe(false);
    });

    it("ignores other Sentry artifacts", async () => {
      await expect(
        readsDataCollection(
          '    implementation("io.sentry:sentry-android-timber:7.0.0")',
        ),
      ).resolves.toBe(true);
    });

    it.each([
      [
        "a version.ref",
        `[versions]\nsentry = "8.60.0"\n\n[libraries]\nsentry-android = { module = "io.sentry:sentry-android", version.ref = "sentry" }\n`,
        true,
      ],
      [
        "an old version.ref",
        `[libraries]\nsentry-android = { module = "io.sentry:sentry-android", version.ref = "sentry" }\n\n[versions]\nsentry = "8.40.0"\n`,
        false,
      ],
      [
        "a BOM and a versionless SDK",
        `[versions]\nsentry = "8.60.0"\n\n[libraries]\nsentry-bom = { module = "io.sentry:sentry-bom", version.ref = "sentry" }\nsentry-android = { module = "io.sentry:sentry-android" }\n`,
        true,
      ],
      [
        "a rich version",
        `[libraries]\nsentry = { module = "io.sentry:sentry-android", version = { strictly = "8.60.0" } }\n`,
        false,
      ],
      [
        "only other libraries",
        `[versions]\nsentry = "8.40.0"\n\n[libraries]\ntimber = { module = "io.sentry:sentry-android-timber", version.ref = "sentry" }\n`,
        true,
      ],
    ])(
      "reads the SDK version from a catalog with %s",
      async (_label, catalog, expected) => {
        writeCatalog(catalog);

        await expect(
          readsDataCollection("    implementation(libs.sentry.android)"),
        ).resolves.toBe(expected);
      },
    );
  });
});
