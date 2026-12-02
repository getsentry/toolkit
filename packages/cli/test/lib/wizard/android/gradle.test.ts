import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addGradlePlugin,
  getNamespace,
} from "../../../../src/lib/wizard/android/gradle.js";
import {
  pluginKts,
  pluginsBlock,
  sourceContext,
  sourceContextKts,
} from "../../../../src/lib/wizard/android/templates.js";
import { execute } from "../../../../src/lib/wizard/utils/bash.js";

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
      ).resolves.toStrictEqual({ pluginAdded: true, gradleCheck: "passed" });

      const insertAt = original.indexOf("}");
      expect(readFileSync(file, "utf8")).toBe(
        original.slice(0, insertAt) +
          pluginKts("5.0.0") +
          original.slice(insertAt) +
          sourceContextKts("my-org", "my-app"),
      );
      expect(execute).toHaveBeenCalledWith("./gradlew");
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
      ).resolves.toStrictEqual({ pluginAdded: true, gradleCheck: "skipped" });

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

    it("does not add the plugin or run ./gradlew when build.gradle can't be written", async () => {
      const original = `plugins {\n    id 'com.android.application'\n}\n`;
      const file = writeGradle("build.gradle", original);
      chmodSync(file, 0o444);

      await expect(
        addGradlePlugin(file, "my-org", "my-app"),
      ).resolves.toStrictEqual({ pluginAdded: false, gradleCheck: "skipped" });
      expect(readFileSync(file, "utf8")).toBe(original);
      expect(execute).not.toHaveBeenCalled();
    });
  });
});
