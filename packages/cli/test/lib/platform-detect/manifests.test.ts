/**
 * Manifest parser tests for platform detection. Each case is a shape seen in
 * a real project that an earlier version misread.
 */

import { describe, expect, test } from "vitest";
import {
  manifestScope,
  parseManifest,
} from "../../../src/lib/platform-detect/manifests.js";

function deps(path: string, content: string) {
  const manifest = parseManifest(path, content);
  return {
    dependencies: [...(manifest?.dependencies ?? [])].sort(),
    devDependencies: [...(manifest?.devDependencies ?? [])].sort(),
  };
}

describe("parseManifest", () => {
  test("pyproject.toml: extras inside an array don't end it", () => {
    const content = [
      "[project]",
      "dependencies = [",
      '  "celery[redis]~=5.7.0",',
      "  # comment",
      '  "Django~=5.2",',
      "]",
      "[dependency-groups]",
      'dev = ["pytest>=8"]',
    ].join("\n");
    expect(deps("pyproject.toml", content)).toEqual({
      dependencies: ["celery", "django"],
      devDependencies: ["pytest"],
    });
  });

  test("pyproject.toml: Poetry tables", () => {
    const content = [
      "[tool.poetry.dependencies]",
      'python = "^3.12"',
      'fastapi = "^0.110"',
      "[tool.poetry.group.dev.dependencies]",
      'ruff = "*"',
    ].join("\n");
    expect(deps("pyproject.toml", content)).toEqual({
      dependencies: ["fastapi"],
      devDependencies: ["ruff"],
    });
  });

  test("requirements.txt skips options and normalizes names", () => {
    expect(
      deps("requirements/base.txt", "-r common.txt\nFlask_Login==0.6\n# x\n"),
    ).toEqual({ dependencies: ["flask-login"], devDependencies: [] });
  });

  test("Gemfile: dev and test groups, other blocks", () => {
    const content = [
      'gem "rails", "~> 8.0"',
      "platforms :jruby do",
      '  gem "jdbc"',
      "end",
      "group :development, :test do",
      '  gem "rspec-rails"',
      '  if RUBY_PLATFORM.include?("darwin")',
      '    gem "terminal-notifier"',
      "  end",
      '  gem "debug" if ENV["DEBUG"]',
      '  gem "rubocop"',
      "end",
      "group :production do",
      '  gem "pg"',
      "end",
    ].join("\n");
    expect(deps("Gemfile", content)).toEqual({
      dependencies: ["jdbc", "pg", "rails"],
      devDependencies: ["debug", "rspec-rails", "rubocop", "terminal-notifier"],
    });
  });

  test("Gradle: applied plugins and coordinates, not `apply false`", () => {
    const content = [
      "plugins {",
      '  id("com.android.application") apply false',
      "  alias(libs.plugins.android.application)",
      '  id "org.springframework.boot" version "3.3.0"',
      "}",
      'dependencies { implementation("io.sentry:sentry-android:8.0.0") }',
    ].join("\n");
    expect(deps("app/build.gradle.kts", content).dependencies).toEqual([
      "io.sentry:sentry-android",
      "plugin:com.android.application",
      "plugin:org.springframework.boot",
    ]);
    expect(
      deps(
        "build.gradle",
        "plugins { id 'com.android.application' apply false }",
      ).dependencies,
    ).toEqual([]);
    expect(
      deps(
        "build.gradle.kts",
        [
          "plugins {",
          '  id("com.android.application") version "8.5.0" apply false',
          '  id("org.springframework.boot").version("3.3.0") apply false',
          "  id 'org.jetbrains.kotlin.android' version '2.0.0' apply false",
          "}",
        ].join("\n"),
      ).dependencies,
    ).toEqual([]);
  });

  test("Gradle: Groovy catalog aliases, not commented-out plugins", () => {
    const content = [
      "plugins {",
      "  alias libs.plugins.android.application",
      "  // id 'org.springframework.boot'",
      "  /* alias(libs.plugins.kotlin.android) */",
      "}",
      "// implementation 'io.sentry:sentry-android:8.0.0'",
      "repositories { maven { url 'https://maven.example.com' } }",
    ].join("\n");
    expect(deps("app/build.gradle", content).dependencies).toEqual([
      "plugin:com.android.application",
    ]);
  });

  test("project.pbxproj: target SDKs, without simulators", () => {
    const content = [
      "SDKROOT = iphoneos;",
      "SDKROOT = watchos;",
      'SUPPORTED_PLATFORMS = "macosx iphonesimulator";',
    ].join("\n");
    expect(
      deps("App/App.xcodeproj/project.pbxproj", content).dependencies,
    ).toEqual(["sdk:iphoneos", "sdk:macosx", "sdk:watchos"]);
  });

  test("pom.xml: parent and test scope", () => {
    const content = `<project>
      <parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId></parent>
      <dependencies>
        <dependency><groupId>junit</groupId><artifactId>junit</artifactId><scope>test</scope></dependency>
      </dependencies>
    </project>`;
    expect(deps("pom.xml", content)).toEqual({
      dependencies: ["org.springframework.boot:spring-boot-starter-parent"],
      devDependencies: ["junit:junit"],
    });
  });

  test("csproj: project SDK and package references", () => {
    const content = `<Project Sdk="Microsoft.NET.Sdk.Web">
      <ItemGroup><PackageReference Include="Sentry.AspNetCore" Version="5.0.0" /></ItemGroup>
    </Project>`;
    expect(deps("src/Api/Api.csproj", content).dependencies).toEqual([
      "Sentry.AspNetCore",
      "sdk:Microsoft.NET.Sdk.Web",
    ]);
  });

  test("pubspec.yaml: only top-level dependency keys", () => {
    const content = [
      "name: app",
      "dependencies:",
      "  flutter:",
      "    sdk: flutter",
      "  sentry_flutter: ^9.0.0",
      "dev_dependencies:",
      "  flutter_test:",
      "    sdk: flutter",
    ].join("\n");
    expect(deps("pubspec.yaml", content)).toEqual({
      dependencies: ["flutter", "sentry_flutter"],
      devDependencies: ["flutter_test"],
    });
  });

  test("go.mod: require blocks and single lines; indirect modules are left out", () => {
    const content = [
      "module example.com/app",
      "require github.com/labstack/echo/v4 v4.12.0",
      "require (",
      "\tgithub.com/getsentry/sentry-go v0.30.0",
      "\tgithub.com/gin-gonic/gin v1.10.0 // indirect",
      "\t// comment",
      ")",
    ].join("\n");
    expect(deps("go.mod", content).dependencies).toEqual([
      "github.com/getsentry/sentry-go",
      "github.com/labstack/echo/v4",
    ]);
  });

  test("package.json: name, app and library traits, workspaces; broken JSON reads as empty", () => {
    const library = parseManifest(
      "packages/ui/package.json",
      JSON.stringify({
        name: "@acme/ui",
        exports: "./index.js",
        publishConfig: { access: "public" },
        dependencies: { react: "19" },
      }),
    );
    expect(library?.name).toBe("@acme/ui");
    expect([...(library?.traits ?? [])].sort()).toEqual([
      "exports",
      "published",
    ]);
    const root = parseManifest(
      "package.json",
      JSON.stringify({
        private: true,
        workspaces: { packages: ["apps/*", "packages/*"] },
        scripts: { dev: "turbo dev", start: "node server.js" },
      }),
    );
    expect([...(root?.traits ?? [])].sort()).toEqual([
      "devScript",
      "private",
      "startScript",
      "workspaceRoot",
    ]);
    expect(root?.workspaces).toEqual(["apps/*", "packages/*"]);
    expect(deps("package.json", "{ not json")).toEqual({
      dependencies: [],
      devDependencies: [],
    });
  });

  test("other ecosystems: names, workspaces, and local references", () => {
    const pyproject = parseManifest(
      "pyproject.toml",
      [
        "[project]",
        'name = "Acme_API"',
        "[project.scripts]",
        'acme = "acme:main"',
        "[tool.uv.workspace]",
        'members = ["packages/*",',
        '  "apps/api"]',
      ].join("\n"),
    );
    expect(pyproject?.name).toBe("acme-api");
    expect([...(pyproject?.traits ?? [])].sort()).toEqual([
      "bin",
      "workspaceRoot",
    ]);
    expect(pyproject?.workspaces).toEqual(["packages/*", "apps/api"]);
    expect(parseManifest("go.mod", "module example.com/acme\n")?.name).toBe(
      "example.com/acme",
    );
    const csproj = parseManifest(
      "src/App/App.csproj",
      `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><OutputType>Exe</OutputType><UseMaui>true</UseMaui></PropertyGroup>
        <ItemGroup><ProjectReference Include="..\\Core\\Core.csproj" /></ItemGroup>
      </Project>`,
    );
    expect(csproj?.dependencies.has("property:UseMaui")).toBe(true);
    expect([...(csproj?.traits ?? [])]).toEqual(["bin"]);
    expect(csproj?.localDependencies).toEqual(["../Core/Core.csproj"]);
    expect(
      deps(
        "app/build.gradle.kts",
        'dependencies { implementation(project(":core:data")) }',
      ).dependencies,
    ).toEqual(["gradle-project::core:data"]);
    expect(
      parseManifest(
        "pom.xml",
        "<project><modules><module>api</module><module>web</module></modules></project>",
      )?.workspaces,
    ).toEqual(["api", "web"]);
    expect([
      ...(parseManifest("pubspec.yaml", "name: app\npublish_to: none\n")
        ?.traits ?? []),
    ]).toEqual(["private"]);
  });

  test("returns undefined for other files", () => {
    expect(parseManifest("README.md", "")).toBeUndefined();
  });
});

describe("manifestScope", () => {
  test("requirements/ and gradle/ describe the directory above", () => {
    expect(manifestScope("package.json")).toBe("");
    expect(manifestScope("apps/web/package.json")).toBe("apps/web");
    expect(manifestScope("requirements/prod.txt")).toBe("");
    expect(manifestScope("server/requirements/prod.txt")).toBe("server");
    expect(manifestScope("gradle/libs.versions.toml")).toBe("");
    expect(manifestScope("App/App.xcodeproj/project.pbxproj")).toBe("App");
  });

  test("pyproject: a build backend or classifiers mark a package, Poetry package-mode = false an app", () => {
    const library = parseManifest(
      "pyproject.toml",
      '[project]\nname = "fastapi-cache"\nclassifiers = ["Framework :: FastAPI"]\n\n[build-system]\nrequires = ["hatchling"]\n',
    );
    expect([...(library?.traits ?? [])]).toEqual(["published"]);
    const app = parseManifest(
      "pyproject.toml",
      '[tool.poetry]\nname = "api"\npackage-mode = false\n',
    );
    expect([...(app?.traits ?? [])]).toEqual(["private"]);
  });
});
