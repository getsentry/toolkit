/**
 * Platform detection tests over in-memory file trees. Co-location and
 * supersession cases follow Sentry's repository detector tests
 * (tests/sentry/integrations/github/test_multi_platform_detection.py in
 * getsentry/sentry), whose rule format the bundled rules use.
 */

import { describe, expect, test } from "vitest";
import {
  type DetectedApp,
  detectPlatforms,
  type FileSource,
  type FrameworkDef,
} from "../../../src/lib/platform-detect/detect.js";
import { FRAMEWORKS } from "../../../src/lib/platform-detect/detect.js";
import type { PlatformModel } from "../../../src/lib/platform-detect/scorer.js";

function memorySource(files: Record<string, string>): FileSource {
  return {
    files: Object.keys(files),
    async read(paths) {
      return new Map(
        paths.flatMap((p) => (files[p] === undefined ? [] : [[p, files[p]]])),
      );
    },
  };
}

/** Keeps every candidate, so tests see what the rules matched. */
const KEEP_ALL: PlatformModel = {
  version: 1,
  bias: 0,
  weights: { superseded: -10 },
  thresholds: { high: 0.9, medium: 0.6, low: 0.01 },
};

function platformsByApp(apps: DetectedApp[]): Record<string, string[]> {
  return Object.fromEntries(
    apps.map((app) => [app.path, app.candidates.map((c) => c.platform)]),
  );
}

function pkg(dependencies: Record<string, string>, extra: object = {}): string {
  return JSON.stringify({ dependencies, ...extra });
}

describe("detectPlatforms", () => {
  test("finds each app of a monorepo in its own directory, without superseded platforms", async () => {
    const apps = await detectPlatforms(
      memorySource({
        "apps/web/package.json": pkg({ next: "15", react: "19" }),
        "apps/web/next.config.ts": "",
        "backend/pyproject.toml": '[project]\ndependencies = ["fastapi"]\n',
        "node_modules/vue/package.json": pkg({ vue: "3" }),
      }),
      { model: KEEP_ALL },
    );
    expect(platformsByApp(apps)).toEqual({
      backend: ["python-fastapi"],
      "apps/web": ["javascript-nextjs"],
    });
  });

  test("a superseded platform scores lower than the one superseding it", async () => {
    const [app] = await detectPlatforms(
      memorySource({ "package.json": pkg({ next: "15", react: "19" }) }),
      { model: KEEP_ALL, keepAll: true },
    );
    const react = app?.candidates.find(
      (c) => c.platform === "javascript-react",
    );
    expect(app?.candidates[0]?.platform).toBe("javascript-nextjs");
    expect(react?.features).toContain("superseded");
  });

  test("an Astro app supersedes the UI frameworks it renders", async () => {
    const [app] = await detectPlatforms(
      memorySource({
        "package.json": pkg({ astro: "5", svelte: "5", react: "19" }),
      }),
      { model: KEEP_ALL, keepAll: true },
    );
    expect(app?.candidates[0]?.platform).toBe("javascript-astro");
    for (const platform of ["javascript-svelte", "javascript-react"]) {
      const candidate = app?.candidates.find((c) => c.platform === platform);
      expect(candidate?.features).toContain("superseded");
    }
  });

  test("an Expo app supersedes React Native", async () => {
    const [app] = await detectPlatforms(
      memorySource({
        "package.json": pkg({ expo: "52", "react-native": "0.76" }),
      }),
      { model: KEEP_ALL, keepAll: true },
    );
    const reactNative = app?.candidates.find(
      (c) => c.platform === "react-native",
    );
    expect(app?.candidates[0]?.platform).toBe("expo");
    expect(reactNative?.features).toContain("superseded");
  });

  test("a React Native app with committed native shells isn't an Expo app", async () => {
    const [app] = await detectPlatforms(
      memorySource({
        "package.json": pkg({ expo: "52", "react-native": "0.76" }),
        "ios/App.xcodeproj/project.pbxproj": "SDKROOT = iphoneos;",
        "android/app/build.gradle": "plugins { id 'com.android.application' }",
      }),
      { model: KEEP_ALL, keepAll: true },
    );
    expect(app?.candidates.map((c) => c.platform)).not.toContain("expo");
    expect(app?.candidates[0]?.platform).toBe("react-native");
  });

  test("a React Native app's native shells aren't apps of their own", async () => {
    const apps = await detectPlatforms(
      memorySource({
        "package.json": pkg({ "react-native": "0.76" }),
        "android/build.gradle": "buildscript { }",
        "ios/App.xcodeproj/project.pbxproj": "SDKROOT = iphoneos;",
        "android/app/build.gradle": "plugins { id 'com.android.application' }",
      }),
      { model: KEEP_ALL, keepAll: true },
    );
    expect(apps.map((a) => a.path)).toEqual([""]);
    expect(apps[0]?.candidates.map((c) => c.platform)).not.toContain("android");
  });

  test("an Electron app keeps its renderer framework as a candidate", async () => {
    const [app] = await detectPlatforms(
      memorySource({
        "package.json": pkg({ electron: "33", react: "19" }),
      }),
      { model: KEEP_ALL, keepAll: true },
    );
    const react = app?.candidates.find(
      (c) => c.platform === "javascript-react",
    );
    expect(react?.features).not.toContain("superseded");
  });

  test("a Python Lambda app with serverless.yml isn't a Node Lambda app", async () => {
    const apps = await detectPlatforms(
      memorySource({
        "serverless.yml": "service: api",
        "requirements.txt": "flask\n",
      }),
      { model: KEEP_ALL, keepAll: true },
    );
    expect(
      apps.flatMap((a) => a.candidates).map((c) => c.platform),
    ).not.toContain("node-awslambda");
  });

  test("`every` rules must match in the same directory", async () => {
    const frameworks: FrameworkDef[] = [
      {
        platform: "dotnet-aspnetcore",
        base_platform: "dotnet",
        every: [{ match_ext: ".csproj" }, { path: "appsettings.json" }],
      },
    ];
    const scattered = await detectPlatforms(
      memorySource({
        "tools/deploy/deploy.csproj": "",
        "backend/appsettings.json": "",
      }),
      { frameworks, model: KEEP_ALL },
    );
    expect(scattered).toEqual([]);
    const together = await detectPlatforms(
      memorySource({
        "apps/web/web.csproj": "",
        "apps/web/appsettings.json": "",
      }),
      { frameworks, model: KEEP_ALL },
    );
    expect(platformsByApp(together)).toEqual({
      "apps/web": ["dotnet-aspnetcore"],
    });
  });

  test("an Xcode project's platform comes from its SDKROOT", async () => {
    const apps = await detectPlatforms(
      memorySource({
        "Mac/Mac.xcodeproj/project.pbxproj": "SDKROOT = macosx;",
        "Phone/Phone.xcodeproj/project.pbxproj": "SDKROOT = iphoneos;",
      }),
      { model: KEEP_ALL },
    );
    expect(platformsByApp(apps)).toEqual({
      Mac: ["apple-macos"],
      Phone: ["apple-ios"],
    });
  });

  test("appsettings.json alone doesn't make a .NET app ASP.NET Core", async () => {
    const [worker] = await detectPlatforms(
      memorySource({
        "Worker.csproj": '<Project Sdk="Microsoft.NET.Sdk.Worker"></Project>',
        "appsettings.json": "{}",
      }),
      { model: KEEP_ALL, keepAll: true },
    );
    expect(worker?.candidates.map((c) => c.platform)).toEqual(["dotnet"]);
  });

  test("content rules read only the files they name", async () => {
    const apps = await detectPlatforms(
      memorySource({ Podfile: "platform :ios, '15.0'\n" }),
      { model: KEEP_ALL },
    );
    expect(platformsByApp(apps)).toEqual({ "": ["apple-ios"] });
  });

  test("lists the Sentry SDKs an app depends on, not other @sentry packages", async () => {
    const [app] = await detectPlatforms(
      memorySource({
        "package.json": pkg({
          react: "19",
          "@sentry/react": "10",
          "@sentry/vite-plugin": "4",
        }),
      }),
      { model: KEEP_ALL },
    );
    expect(app?.sentrySdks).toEqual(["@sentry/react"]);
  });

  test("scores each workspace package with app-or-library features", async () => {
    const apps = await detectPlatforms(
      memorySource({
        "package.json": JSON.stringify({
          private: true,
          workspaces: ["apps/*", "packages/*"],
        }),
        "apps/web/package.json": pkg(
          { next: "15", react: "19", "@acme/ui": "workspace:*" },
          {
            name: "web",
            private: true,
            scripts: { dev: "next dev", start: "next start" },
          },
        ),
        "apps/web/Dockerfile": "",
        "packages/ui/package.json": pkg(
          { react: "19" },
          { name: "@acme/ui", exports: "./index.ts" },
        ),
      }),
      { model: KEEP_ALL, keepAll: true },
    );
    const featuresOf = (path: string) =>
      apps.find((a) => a.path === path)?.candidates[0]?.features ?? [];
    expect(featuresOf("apps/web")).toEqual(
      expect.arrayContaining([
        "workspaceMember",
        "pkg:private",
        "pkg:startScript",
        "deployFile",
        "sig:javascript-nextjs:pkg=next",
        "dependency@javascript-nextjs",
      ]),
    );
    expect(featuresOf("packages/ui")).toEqual(
      expect.arrayContaining(["workspaceMember", "dependedOn", "pkg:exports"]),
    );
  });

  test("drops candidates below the low threshold unless keepAll is set", async () => {
    const files = { "package.json": pkg({}) };
    const strict: PlatformModel = {
      ...KEEP_ALL,
      weights: { fallback: -10 },
    };
    expect(
      await detectPlatforms(memorySource(files), { model: strict }),
    ).toEqual([]);
    const kept = await detectPlatforms(memorySource(files), {
      model: strict,
      keepAll: true,
    });
    expect(kept[0]?.candidates[0]).toMatchObject({
      platform: "node",
      level: "low",
    });
  });

  test("an app's platforms are the candidates above their platform's threshold", async () => {
    const files = {
      "package.json": pkg({ "@sveltejs/kit": "2", svelte: "5" }),
      "wrangler.toml": "",
    };
    const model: PlatformModel = {
      ...KEEP_ALL,
      weights: { superseded: -10, dependency: 2, configFile: 0.2 },
      platformThresholds: { "node-cloudflare-workers": 0.5 },
    };
    const [app] = await detectPlatforms(memorySource(files), { model });
    expect(app?.platforms).toEqual([
      "javascript-sveltekit",
      "node-cloudflare-workers",
    ]);
    const strict = { ...model, platformThresholds: {} };
    const [strictApp] = await detectPlatforms(memorySource(files), {
      model: strict,
    });
    expect(strictApp?.platforms).toEqual(["javascript-sveltekit"]);
  });
});

test("no rule matches Sentry's own packages or files, so labels read from them can't leak into features", () => {
  expect(JSON.stringify(FRAMEWORKS)).not.toMatch(/sentry/i);
});
