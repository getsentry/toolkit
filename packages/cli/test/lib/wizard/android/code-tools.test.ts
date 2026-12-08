import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  findActivitySourceFile,
  getLastImportLineLocation,
  patchMainActivity,
} from "../../../../src/lib/wizard/android/code-tools.js";

describe("code-tools", () => {
  describe("getLastImportLineLocation", () => {
    it("returns proper line index", () => {
      const code = `import a.b.c;\n` + `//<insert-location>\n` + `class X {}`;
      expect(getLastImportLineLocation(code)).toBe(
        code.indexOf("//<insert-location>"),
      );
    });

    it("returns the line after the package declaration when there are no imports", () => {
      const code =
        `package com.example\n` + `//<insert-location>\n` + `class X {}`;
      expect(getLastImportLineLocation(code)).toBe(
        code.indexOf("//<insert-location>"),
      );
    });

    it("returns proper line index when static import is used", () => {
      const code =
        `import static a.b.c;\n` + `//<insert-location>\n` + `class X {}`;
      expect(getLastImportLineLocation(code)).toBe(
        code.indexOf("//<insert-location>"),
      );
    });

    it("returns proper line index when wildcard import is used", () => {
      const code = `import a.b.*\n` + `//<insert-location>\n` + `class X {}`;
      expect(getLastImportLineLocation(code)).toBe(
        code.indexOf("//<insert-location>"),
      );
    });

    it("returns proper line index when alias import is used", () => {
      const code =
        `import static a.b.c as d\n` + `//<insert-location>\n` + `class X {}`;
      expect(getLastImportLineLocation(code)).toBe(
        code.indexOf("//<insert-location>"),
      );
    });

    it("returns proper line index when multiple imports are present", () => {
      const code =
        `import static a.b.c as d\n` +
        `import a.b.*\n` +
        `import static a.b.c;\n` +
        `import a.b.c;\n` +
        `//<insert-location>\n` +
        `class X {}`;
      expect(getLastImportLineLocation(code)).toBe(
        code.indexOf("//<insert-location>"),
      );
    });
  });

  describe("findActivitySourceFile", () => {
    it.each([
      ["a relative name", ".MainActivity"],
      ["a name without a dot", "MainActivity"],
      ["a fully qualified name", "com.example.MainActivity"],
    ])("finds the activity from %s", async (_label, activityName) => {
      const appDir = mkdtempSync(path.join(tmpdir(), "android-activity-test-"));
      try {
        const dir = path.join(appDir, "src", "main", "java", "com", "example");
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, "MainActivity.kt"), "");

        await expect(
          findActivitySourceFile(appDir, "com.example", activityName),
        ).resolves.toBe(path.join(dir, "MainActivity.kt"));
      } finally {
        rmSync(appDir, { recursive: true });
      }
    });
  });

  describe("patchMainActivity", () => {
    // Android Studio's "Empty Views Activity" templates.
    const javaActivity = `package com.example.app;

import android.os.Bundle;

import androidx.appcompat.app.AppCompatActivity;

public class MainActivity extends AppCompatActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
    }
}
`;
    const kotlinActivity = `package com.example.app

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
    }
}
`;

    describe.each([
      {
        language: "Java",
        fileName: "MainActivity.java",
        source: javaActivity,
        superOnCreate: "super.onCreate(savedInstanceState);",
        listener:
          "new android.view.ViewTreeObserver.OnGlobalLayoutListener() {",
        callback: "public void onGlobalLayout() {",
        guard:
          "if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {",
      },
      {
        language: "Kotlin",
        fileName: "MainActivity.kt",
        source: kotlinActivity,
        superOnCreate: "super.onCreate(savedInstanceState)",
        listener:
          "object : android.view.ViewTreeObserver.OnGlobalLayoutListener {",
        callback: "override fun onGlobalLayout() {",
        guard:
          "if ((applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {",
      },
    ])(
      "test error snippet in a $language activity",
      ({ fileName, source, superOnCreate, listener, callback, guard }) => {
        function patch(): string {
          const dir = mkdtempSync(path.join(tmpdir(), "android-patch-test-"));
          try {
            const file = path.join(dir, fileName);
            writeFileSync(file, source);
            expect(patchMainActivity(file)).toBe(true);
            return readFileSync(file, "utf8");
          } finally {
            rmSync(dir, { recursive: true });
          }
        }

        it("is inserted right after super.onCreate", () => {
          const result = patch();
          expect(result).toContain(
            `${superOnCreate}\n    // Sends a test error once`,
          );
          expect(result.indexOf(guard)).toBeLessThan(
            result.indexOf("setContentView(R.layout.activity_main)"),
          );
        });

        it("indents every line by a multiple of 4 spaces", () => {
          const result = patch();
          const snippetStart =
            result.indexOf(superOnCreate) + superOnCreate.length;
          const snippet = result.slice(
            snippetStart,
            result.indexOf("        setContentView(", snippetStart),
          );
          const misindented = snippet
            .split("\n")
            .filter((line) => line.trim() !== "")
            .filter((line) => !/^( {4})*\S/.test(line));
          expect(snippet).toContain("Sentry.captureException(e)");
          expect(misindented).toEqual([]);
        });

        it("removes its listener on the first layout", () => {
          const result = patch();
          const callbackBody = result.slice(result.indexOf(callback));
          expect(result).toContain(listener);
          expect(callbackBody.split("\n")[1]?.trim()).toMatch(
            /^contentView\.(getViewTreeObserver\(\)|viewTreeObserver)\.removeOnGlobalLayoutListener\(this\);?$/,
          );
        });

        it("only runs in debuggable builds", () => {
          const result = patch();
          expect(result).toContain(guard);
          expect(result.indexOf(guard)).toBeLessThan(
            result.indexOf("addOnGlobalLayoutListener("),
          );
          expect(result).not.toContain("BuildConfig");
        });

        it("captures the test error", () => {
          expect(patch()).toContain("Sentry.captureException(e)");
        });
      },
    );

    it("adds the Sentry import when only other io.sentry classes are imported", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "android-patch-test-"));
      try {
        const file = path.join(dir, "MainActivity.kt");
        writeFileSync(
          file,
          "package com.example\n\nimport io.sentry.SentryOptions\n\nclass MainActivity : Activity() {\n  override fun onCreate(savedInstanceState: Bundle?) {\n    super.onCreate(savedInstanceState)\n  }\n}\n",
        );

        expect(patchMainActivity(file)).toBe(true);
        expect(readFileSync(file, "utf8")).toMatch(
          /^import io\.sentry\.Sentry$/m,
        );
      } finally {
        rmSync(dir, { recursive: true });
      }
    });
  });
});
